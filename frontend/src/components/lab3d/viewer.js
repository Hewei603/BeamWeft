import {
  Box3, BoxGeometry, DirectionalLight, EdgesGeometry, HemisphereLight,
  LineBasicMaterial, LineSegments, MathUtils, Matrix4, Ray, Raycaster,
  Scene, Vector2, Vector3, WebGLRenderer,
} from 'three';
import {axisHeight, boardSize, gridPitch, buildBeams, buildHardware, disposeTree} from './optomechanics.js';
import {mountSpacingFactor, routeLeg, splitTrace, station, tableFrame} from './benchFrame.js';
import {createTableCamera} from './tableCamera.js';

const {clamp} = MathUtils;
const virtual = item=>item.kind==='source'||item.kind==='probe';
const canMove = item=>!item?.locked&&Number.isFinite(item?.min)&&Number.isFinite(item.max)&&item.min<item.max;

// Parent rerenders (including Agent polling) can create identical new arrays.
// Check the solver values rather than uploading identical meshes each time.
function sameTraces(a,b) {
  return a===b || (a.length===b.length && a.every((trace,i)=>{
    const other=b[i];
    if(trace.color!==other.color||trace.pathUid!==other.pathUid||trace.points.length!==other.points.length)return false;
    return trace.points.every(([z,t,s],k)=>z===other.points[k][0]&&t===other.points[k][1]&&s===other.points[k][2]);
  }));
}

// Moving a terminal optic can change the total length. Retain the same
// millimetre transform and mount sizes until the path itself changes.
export function spatialLayout(model,previous) {
  const routes=model.routes3d||{};
  const orientation=JSON.stringify(Object.entries(routes).map(([key,path])=>[key,path.map(l=>l.angle)]));
  const prior=new Map(previous?.items.map(i=>[i.key,i]));
  const density=mountSpacingFactor(model.items);
  const keep=previous?.orientation===orientation&&previous.density===density&&model.items.some(i=>prior.has(i.key));
  const frame=keep?previous.frame:tableFrame(model.min,model.max,routes,model.items);
  const scale=frame.scale;
  const axis=z=>(z-frame.x)*scale;
  const world=(leg,z)=>{
    const p=leg?station(leg,z):{x:z,y:0};
    return {x:axis(p.x),y:(p.y-frame.y)*scale};
  };
  const legs=item=>routes[item.pathUid??'primary'];
  const mapTrace=beam=>splitTrace(beam.points,legs(beam)).map(({points,leg})=>({
    points,angle:leg?.angle??0,at:z=>world(leg,z),
  }));
  const items=model.items.map(i=>{
    const length=Number.isFinite(i.end)?i.end-i.z:0;
    const centre=i.z+length/2;
    const leg=routeLeg(legs(i),centre);
    const {x,y:depth}=world(leg,centre);
    const angle=leg?.angle??0,normal=i.normalAngle??angle;
    const along=new Vector3(Math.cos(angle),0,Math.sin(angle));
    const pose=new Matrix4().makeRotationY(-normal).setPosition(x,0,depth);
    return {...i,x,depth,centre,along,normal,pose,inverse:pose.clone().invert(),length:Math.abs(length*scale)};
  });
  // Separate stages and branches may share the same local z values while
  // sitting far apart on the slab. Size mounts only against their own train.
  const trains=new Map();
  for(const i of items)if(!virtual(i)){
    const path=i.pathUid??'primary';
    if(!trains.has(path))trains.set(path,[]);
    trains.get(path).push(i);
  }
  for(const placed of trains.values()){
    placed.sort((a,b)=>a.centre-b.centre);
    for(const [index,i] of placed.entries()){
      const before=prior.get(i.key);
      const gap=Math.min(i.centre-(placed[index-1]?.centre??-Infinity),
        (placed[index+1]?.centre??Infinity)-i.centre);
      i.stretch=keep&&before?.kind===i.kind?before.stretch:clamp(gap*scale/18,.22,1);
    }
  }
  const board={...boardSize};
  // Grow the slab in whole grid pitches if a user drags an end beyond the
  // original footprint. This keeps the tapped holes and all other mounts put.
  const expand=(x,y)=>{
    board.width=Math.max(board.width,2*gridPitch*Math.ceil((Math.abs(x)+23)/gridPitch));
    board.depth=Math.max(board.depth,2*gridPitch*Math.ceil((Math.abs(y)+23)/gridPitch));
  };
  for(const i of items){
    i.stretch??=1;
    i.width=virtual(i)?1.2:Math.max(i.length+1.7,13*i.stretch);
    const half=Math.max(i.width/2,virtual(i)?1.6:8*i.stretch);
    i.hit=new Box3(new Vector3(-half,virtual(i)?axisHeight-14:0,-15),
      new Vector3(half,axisHeight+(i.kind==='aperture'?18:16),15));
    if(i.emitter)i.hit=new Box3(new Vector3(-21,0,-11),new Vector3(0,axisHeight+9,11));
    // Mirror adjusters protrude behind the cell. A drag on their heads
    // belongs to that mirror just like a drag on the cell.
    if(i.kind==='mirror')i.knobs=new Box3(new Vector3(-9*i.stretch,axisHeight+9,-15),
      new Vector3(12*i.stretch,axisHeight+16,15));
    expand(Math.abs(i.x)+half*Math.abs(i.along.x),Math.abs(i.depth)+half*Math.abs(i.along.z));
  }
  const endpoints=[];
  for(const path of Object.values(routes))for(const leg of path){
    endpoints.push(world(leg,leg.start),world(leg,leg.end));
  }
  if(!endpoints.length)endpoints.push(world(null,model.min),world(null,model.max));
  for(const point of endpoints)expand(point.x,point.y);
  return {items,scale,axis,mapTrace,board,frame,orientation,endpoints,density};
}

const vec=(...args)=>new Vector3(...args);
const basis=(camera,index)=>new Vector3().setFromMatrixColumn(camera.matrixWorld,index);
export function slideAxis(item,camera,px){
  if(!canMove(item))return null;
  const axis=new Vector2(basis(camera,0).dot(item.along),-basis(camera,1).dot(item.along));
  return axis.length()>.18?axis.multiplyScalar(px):null;
}

export function tableGesture(item,axis,pan){
  if(pan)return 'pan';
  if(!item)return 'orbit';
  return axis?'slide':'select';
}

// Gestures keep their original pointer anchor. On a new preview, translate
// only by the distance the pointer is ahead of the latest rendered proposal.
export function slideOffset(layout,gesture) {
  const current=layout.items.find(i=>i.key===gesture.item.key);
  return current ? (gesture.value-current.z)*layout.scale : 0;
}
const light=(colour,power,...pos)=>{
  const lamp=new DirectionalLight(colour,power);
  lamp.position.set(...pos);
  return lamp;
};

export function createViewer(parent,tooltip,lightMode,callbacks) {
  const renderer=new WebGLRenderer({antialias:true,alpha:true,powerPreference:'low-power'});
  const canvas=renderer.domElement;
  canvas.tabIndex=0;
  canvas.setAttribute('aria-label',callbacks.current.description);
  parent.appendChild(canvas);
  const scene=new Scene();
  scene.add(new HemisphereLight(0xffffff,0xc6b899,1.28),
    light(0xfff7ea,2.25,-3,6,2), light(0xcbe6ff,1.8,4,2,-3), light(0xe9efff,.74,-2,-1,3));
  const geometry=new BoxGeometry();
  const outline=new LineSegments(new EdgesGeometry(geometry),new LineBasicMaterial({
    color:lightMode?0x03625b:0x88f5d9,transparent:true,opacity:.86,depthTest:false,
  }));
  geometry.dispose();
  outline.renderOrder=3;
  scene.add(outline);
  const point=new Vector3(),caster=new Raycaster(),localRay=new Ray();
  const view=createTableCamera(name=>callbacks.current.onViewChange?.(name)),{camera}=view;
  let w=0,h=0;
  let model,layout,hardware,beams,guide,selected,hover,gesture,hidden=false;
  let frame=null,closed=false,failed=false;
  const pointers=new Map();
  const fail=(event)=>{
    event?.preventDefault();
    if(closed||failed)return;
    failed=true;
    callbacks.current.onFailure?.();
  };
  const show=(item,dx=0)=>{
    tooltip.hidden=!item;
    outline.visible=!!item;
    if(!item)return;
    const centre=vec(item.x,axisHeight,item.depth).addScaledVector(item.along,dx);
    const screen=centre.clone().project(camera);
    const up=basis(camera,1);
    const localUp=up.transformDirection(item.inverse);
    const envelope=view.px*(Math.abs(localUp.x)*(item.width+1)/2+Math.abs(localUp.y)*16.5+Math.abs(localUp.z)*16);
    const left=(1+screen.x)*w/2, top=(1-screen.y)*h/2-envelope;
    if(left<0||left>w||top>h+10||top+2*envelope<0)tooltip.hidden=true;
    else{
      const z=item.z+dx/layout.scale;
      const label=item.label||item.key;
      const value=Number(z.toPrecision(6));
      const held=gesture?.kind==='select'&&gesture.item===item;
      const {release,readonly,locked,edgeOn}=callbacks.current;
      const hint=gesture?.dragged&&gesture.kind==='slide'?release:
        item.locked&&(held||hover===item)?(item.lockReason||locked):held?(canMove(item)?edgeOn:readonly):null;
      const text=(item.readout&&!hint?item.readout+' · ':'')+'z = '+value+' mm'+(hint?' · '+hint:'');
      if(tooltip.firstChild.textContent!==label)tooltip.firstChild.textContent=label;
      if(tooltip.lastChild.textContent!==text)tooltip.lastChild.textContent=text;
      tooltip.style.left=clamp(left,Math.min(141,w/2),Math.max(w-141,w/2))+'px';
      const limit=left>w-480?(w<280?118:88):39;
      const below=top+2*envelope+38;
      tooltip.style.top=clamp(top-6<limit&&below<h?below:top-6,limit,h-8)+'px';
    }
    outline.position.copy(centre);
    outline.rotation.y=-item.normal;
    outline.scale.set(item.width+1,33,32);
  };
  // A DOM reticle follows the actual camera projection. No GPU resources,
  // independent animation loop, or changes to the photographic export.
  let activity=null;
  function trackActivity(key,box,move=false){
    activity=key?{key,box,move}:null;
    if(activity)schedule();
  }
  function projectActivity(){
    const {key,box,move}=activity;
    const optic=layout.items.find(i=>i.key===key);
    box.hidden=!optic||!!gesture;
    if(box.hidden)return;
    const position=()=>vec(optic.x,axisHeight,optic.depth).project(camera);
    if(move){
      const now=performance.now();
      if(!activity.start){
        activity.start=now;
        activity.px=view.px*clamp(Math.min(w,h)*.24/(view.px*38),.65,3);
        activity.previous=0;
      }
      const t=window.matchMedia('(prefers-reduced-motion: reduce)').matches?1:Math.min(1,(now-activity.start)/360);
      const step=t>=1?1:1-((1-t)/(1-activity.previous))**3;
      activity.previous=t;
      const p=position();
      view.pan(-p.x*w/2*step,p.y*h/2*step);
      view.magnify((activity.px/view.px)**step);
      if(t===1)activity.move=false;
      else schedule();
    }
    const p=position();
    box.style.left=(1+p.x)*w/2+'px';
    box.style.top=(1-p.y)*h/2+'px';
    box.style.width=clamp(view.px*(optic.width+27),42,w*.68)+'px';
    box.style.height=clamp(view.px*44,54,h*.72)+'px';
  }
  let probe=null;
  function atStation(leg,z){
    const {x,y}=station(leg,z);
    return vec((x-layout.frame.x)*layout.scale,axisHeight,(y-layout.frame.y)*layout.scale);
  }
  function focusChannel(channel){
    const leg=routeLeg(model?.routes3d?.[channel.pathUid],channel.start);
    if(!leg||!layout)return;
    cancel();
    const end=Math.min(leg.end,channel.firstOptic??channel.end);
    const target=atStation(leg,(channel.start+end)/2);
    view.focusTrain(target.x,target.z,leg.angle,Math.abs(end-channel.start)*layout.scale);
    schedule();
  }
  function projectProbe(){
    const {channel,z,marker}=probe;
    const legs=model.routes3d[channel.pathUid]||[];
    const leg=routeLeg(legs,z);
    marker.hidden=!leg||hidden||z<leg.start||z>leg.end;
    if(marker.hidden)return;
    const project=(leg,z)=>{
      const v=atStation(leg,z).project(camera);
      return {x:(1+v.x)*w/2,y:(1-v.y)*h/2,z};
    };
    const p=project(leg,z);
    const size=clamp(17*view.px,18,38);
    const across=vec(-Math.sin(leg.angle),0,Math.cos(leg.angle));
    const a=basis(camera,0),b=basis(camera,1);
    marker.style.left=p.x+'px';
    marker.style.top=p.y+'px';
    marker.style.setProperty('--probe-size',size+'px');
    marker.style.setProperty('--probe-orientation','matrix('+[across.dot(a),-across.dot(b),-a.y,b.y,0,0].join(',')+')');
    probe.segments=legs.filter(row=>row.end>=channel.start&&row.start<=channel.end)
      .map(row=>[project(row,Math.max(channel.start,row.start)),project(row,Math.min(channel.end,row.end))]);
  }
  function setProbe(channel,z,marker){
    probe=channel?{channel,z,marker}:null;
    // Updating the readout does not need a WebGL draw.
    if(probe&&layout&&w&&h)projectProbe();
  }
  function render(){
    frame=null;
    if(!w||!h||closed||failed||!layout)return;
    try{
      const dragging=gesture?.dragged&&gesture.kind==='slide';
      const item=dragging||gesture?.kind==='select'?gesture.item:hover||layout.items.find(i=>i.key===selected);
      show(item,dragging?gesture.dx:0);
      if(activity)projectActivity();
      if(probe)projectProbe();
      beams.visible=!hidden;
      guide.visible=beams.visible&&model.showGuide;
      const reference=model.stale||(dragging&&Math.abs(slideOffset(layout,gesture))>1e-8);
      for(const group of [beams,guide]){
        for(const mesh of group.children)mesh.material.uniforms.visibility.value=reference ? .42 : 1;
      }
      renderer.render(scene,camera);
    }catch{ fail(); }
  }
  function schedule(){
    if(!closed&&!failed&&frame===null)frame=requestAnimationFrame(render);
  }
  function resize(){
    w=parent.clientWidth;
    h=parent.clientHeight;
    if(!w||!h)return;
    // Cap renderbuffer area on high DPI displays and when in fullscreen.
    const ratio=Math.min(window.devicePixelRatio||1,1.7,Math.sqrt(2300000/(w*h)));
    renderer.setPixelRatio(ratio);
    renderer.setSize(w,h,false);
    view.resize(w,h);
    schedule();
  }
  const obs=new ResizeObserver(resize);
  obs.observe(parent);
  function update(next,key){
    selected=key;
    canvas.setAttribute('aria-label',callbacks.current.description);
    if(next!==model){
      const reset=!model||next.max!==model.max||next.min!==model.min||
        JSON.stringify(next.routes3d)!==JSON.stringify(model.routes3d);
      const isSame=!reset&&model.items.length===next.items.length&&next.items.every((item,index)=>{
        const i=model.items[index];
        return i.key===item.key&&i.kind===item.kind&&i.z===item.z&&i.end===item.end&&
          i.normalAngle===item.normalAngle&&i.pathUid===item.pathUid&&i.emitter===item.emitter&&i.terminal===item.terminal;
      });
      if(gesture?.item){
        const target=next.items.find(i=>i.key===gesture.item.key);
        if(gesture.slide){
          // Preview data can change lengths, axis bounds or apertures between
          // pointer events. Keep the transaction until the target is removed
          // or editing is disabled.
          if(!callbacks.current.beginSlide||!target||target.locked||target.kind!==gesture.item.kind)cancel();
        }else if(!isSame||!target||target.min!==gesture.item.min||target.max!==gesture.item.max||
          target.locked!==gesture.item.locked)cancel();
      }
      const previous=layout;
      const unchanged=isSame&&model.items.every((item,index)=>{
        const i=next.items[index];
        return i.label===item.label&&i.readout===item.readout&&i.locked===item.locked&&i.lockReason===item.lockReason&&
          i.min===item.min&&i.max===item.max;
      });
      if(!unchanged)layout=spatialLayout(next,previous);
      hover=layout.items.find(i=>i.key===hover?.key);
      if(!isSame&&!hardware?.reposition(layout.items,layout.board)){
        const prepared=buildHardware(layout.items,lightMode,layout.board);
        disposeTree(hardware?.root);
        hardware=prepared;
        scene.add(hardware.root);
      }
      if(gesture?.slide)hardware.shift(gesture.item.key,slideOffset(layout,gesture));
      const remap=reset||previous.frame!==layout.frame;
      const widthsChanged=remap||!sameTraces(next.widths,model.widths);
      const guideChanged=remap||next.magnification!==model.magnification||!sameTraces(next.beams,model.beams);
      if(widthsChanged){
        const prepared=buildBeams(next.widths,layout.axis,lightMode,layout.scale,false,layout.mapTrace);
        disposeTree(beams);
        beams=prepared;
        scene.add(beams);
      }
      if(guideChanged){
        const prepared=buildBeams(next.beams,layout.axis,lightMode,layout.scale*next.magnification,true,layout.mapTrace);
        disposeTree(guide);
        guide=prepared;
        scene.add(guide);
      }
      if(!isSame||widthsChanged||guideChanged||next.showGuide!==model.showGuide){
        view.update(layout,next,!!gesture);
      }
      model=next;
    }
    schedule();
  }

  function command(name){
    cancel();
    hover=null;
    if(name==='in'||name==='out')view.magnify(name==='in'?1.25:.8);
    else if(name==='beams')hidden=!hidden;
    else view.fit(name);
    schedule();
    if(name==='beams')return hidden;
  }
  function pick(e){
    const rect=canvas.getBoundingClientRect();
    caster.setFromCamera(new Vector2(2*(e.clientX-rect.left)/rect.width-1,1-2*(e.clientY-rect.top)/rect.height),camera);
    let best=Infinity,hit;
    for(const item of layout.items){
      localRay.copy(caster.ray).applyMatrix4(item.inverse);
      if(!localRay.intersectBox(item.hit,point)&&!(item.knobs&&localRay.intersectBox(item.knobs,point)))continue;
      const distance=localRay.origin.distanceToSquared(point);
      if(distance<best){best=distance;hit=item;}
    }
    return hit;
  }
  const projected=item=>callbacks.current.beginSlide?slideAxis(item,camera,view.px):null;
  function resizeCursor(axis){
    const index=(Math.round(Math.atan2(axis.y,axis.x)*4/Math.PI)+4)%4;
    return ['ew-resize','nwse-resize','ns-resize','nesw-resize'][index];
  }
  function refreshHover(item){
    if(item===hover)return;
    hover=item;
    const axis=projected(item);
    canvas.style.cursor=!item?'grab':axis?resizeCursor(axis):'pointer';
    schedule();
  }
  function release(){
    if(gesture?.kind==='slide')hardware.shift(gesture.item.key,0);
    pointers.clear();
    gesture=null;
    hover=null;
    canvas.style.cursor='grab';
    schedule();
  }
  function cancel(){
    const slide=gesture?.slide;
    release();
    slide?.cancel();
  }
  function pinch(){
    const [a,b]=[...pointers.values()];
    return {x:(a.x+b.x)/2,y:(a.y+b.y)/2,d:Math.max(1,a.distanceTo(b))};
  }
  function down(e){
    if(!layout||failed)return;
    e.preventDefault();
    canvas.focus({preventScroll:true});
    canvas.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId,new Vector2(e.clientX,e.clientY));
    if(pointers.size>1){
      if(gesture?.kind==='slide')hardware.shift(gesture.item.key,0);
      gesture?.slide?.cancel();
      gesture={kind:'pinch',...pinch()};
      hover=null;
      schedule();
      return;
    }
    const item=pick(e);
    const axis=projected(item);
    const kind=tableGesture(item,axis,e.button||e.shiftKey);
    gesture={x:e.clientX,y:e.clientY,axis,kind,item,dx:0,dragged:false};
    canvas.style.cursor=kind==='pan'?'move':kind==='slide'?resizeCursor(axis):kind==='select'?'pointer':'grabbing';
    schedule();
  }
  function move(e){
    if(!layout||failed)return;
    if(!gesture){
      if(!e.buttons)refreshHover(pick(e));
      return;
    }
    if(!pointers.has(e.pointerId))return;
    const start=gesture;
    const previous=pointers.get(e.pointerId);
    const deltaX=e.clientX-previous.x,deltaY=e.clientY-previous.y;
    previous.set(e.clientX,e.clientY);
    if(start.kind==='pinch'){
      const next=pinch();
      const rect=canvas.getBoundingClientRect();
      view.pan(next.x-start.x,next.y-start.y);
      view.magnify(next.d/start.d,next.x-rect.left-w/2,next.y-rect.top-h/2);
      gesture={kind:'pinch',...next};
      schedule();
      return;
    }
    const delta=new Vector2(e.clientX-start.x,e.clientY-start.y);
    if(!start.dragged&&delta.length()<4)return;
    start.dragged=true;
    hover=null;
    if(start.kind==='select')return;
    if(start.kind==='slide'){
      const {item,axis}=start;
      const d=delta.dot(axis)/axis.lengthSq()/layout.scale;
      start.value=clamp(item.z+d,item.min,item.max);
      start.dx=(start.value-item.z)*layout.scale;
      if(!start.slide){
        const begin=callbacks.current.beginSlide;
        if(!begin)return cancel();
        view.hold();
        start.slide=begin(item.key,item.z,item);
      }
      start.slide.move(start.value);
      hardware.shift(item.key,slideOffset(layout,start));
      schedule();
    }else{
      if(start.kind==='pan')view.pan(deltaX,deltaY);
      else view.orbit(-deltaX*.008,deltaY*.007);
      schedule();
    }
  }
  function up(e){
    if(!pointers.has(e.pointerId))return;
    if(gesture?.kind==='slide')move(e);
    const end=gesture;
    release();
    if(end?.slide){
      end.slide.finish();
    }else if(end?.item&&end.kind!=='pan'&&(!end.dragged||end.kind==='select')){
      callbacks.current.onSelect?.(end.item.key);
    }
  }
  function wheel(e){
    if(!w||!h||failed)return;
    e.preventDefault();
    if(gesture)return;
    const rect=canvas.getBoundingClientRect();
    const scroll=e.deltaY*(e.deltaMode?16:1);
    view.magnify(Math.exp(-clamp(scroll,-180,180)*.0016),e.clientX-rect.left-w/2,e.clientY-rect.top-h/2);
    schedule();
    refreshHover(undefined);
  }
  function key(e){
    if(e.ctrlKey||e.metaKey||e.altKey)return;
    if(e.key==='Escape'&&gesture)cancel();
    else if(gesture)return;
    else if(e.key==='Home')command(e.shiftKey?'board':'fit');
    else if(e.key==='+'||e.key==='=')command('in');
    else if(e.key==='-')command('out');
    else if(e.key==='ArrowUp')view.orbit(0,.13);
    else if(e.key==='ArrowDown')view.orbit(0,-.13);
    else if(e.key==='ArrowLeft')view.orbit(-.13,0);
    else if(e.key==='ArrowRight')view.orbit(.13,0);
    else return;
    e.preventDefault();
    e.stopPropagation();
    schedule();
  }
  const events={
    contextmenu:e=>e.preventDefault(),pointerdown:down,pointermove:move,pointerup:up,
    pointercancel:cancel, lostpointercapture:e=>{if(pointers.has(e.pointerId))cancel();},
    pointerleave:()=>{if(!gesture)refreshHover(undefined);},wheel, keydown:key,
    webglcontextlost:fail,blur:()=>{if(gesture)cancel();},
  };
  for(const [name,fn] of Object.entries(events))canvas.addEventListener(name,fn,{passive:false});
  // Copy during the draw, without keeping WebGL drawing buffers alive while idle.
  function snapshot(){
    if(!w||!h||closed||failed||!layout||gesture?.dragged)throw Error('No settled view');
    const picture=document.createElement('canvas');
    picture.width=canvas.width;
    picture.height=canvas.height;
    const ctx=picture.getContext('2d');
    const bg=ctx.createRadialGradient(.48*picture.width,.54*picture.height,0,
      .48*picture.width,.54*picture.height,.68*Math.max(picture.width,picture.height));
    bg.addColorStop(0,lightMode?'#e0dcd5':'#373839');
    bg.addColorStop(1,lightMode?'#f5f2eb':'#1c1c1c');
    ctx.fillStyle=bg;
    ctx.fillRect(0,0,picture.width,picture.height);
    const selectedVisible=outline.visible;
    try{
      outline.visible=false;
      beams.visible=!hidden;
      guide.visible=!hidden&&model.showGuide;
      renderer.render(scene,camera);
      ctx.drawImage(canvas,0,0);
    }finally{
      outline.visible=selectedVisible;
      schedule();
    }
    return picture;
  }
  function dispose(){
    closed=true;
    if(gesture)cancel();
    if(frame!==null)cancelAnimationFrame(frame);
    obs.disconnect();
    for(const [name,fn] of Object.entries(events))canvas.removeEventListener(name,fn);
    disposeTree(scene);
    renderer.dispose();
    renderer.forceContextLoss();
    canvas.remove();
  }
  try{resize();}
  catch(error){dispose();throw error;}
  return {update,command,dispose,snapshot,trackActivity,focusChannel,setProbe,probeSegments:()=>probe?.segments||[]};
}

