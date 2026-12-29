import {Box3, MathUtils, Matrix4, OrthographicCamera, Vector3} from 'three';
import {axisHeight, boardSize} from './optomechanics.js';

const {clamp}=MathUtils;
const top=Math.PI/2-.0001;
const presets={
  fit:[-.39,.49],
  board:[-.18,.72],
  top:[0,top],
  side:[0,0],
};

// Bounds in camera coordinates. Include empty arms, emitter backs, adjusters,
// folded vertices and the drawn envelope, even for disjoint registered paths.
function projectedBounds(layout,model,view,wholeBoard) {
  const bounds=new Box3(),box=new Box3(),pose=new Matrix4(),point=new Vector3();
  let vertical=axisHeight+20;
  if(wholeBoard){
    const {width,depth}=layout.board;
    bounds.min.set(-width/2,-8.2,-depth/2);
    bounds.max.set(width/2,0,depth/2);
    bounds.applyMatrix4(view);
  }
  for(const item of layout.items){
    pose.multiplyMatrices(view,item.pose);
    bounds.union(box.copy(item.hit).applyMatrix4(pose));
    if(item.knobs)bounds.union(box.copy(item.knobs).applyMatrix4(pose));
  }
  for(const {x,y} of layout.endpoints){
    bounds.expandByPoint(point.set(x,axisHeight,y).applyMatrix4(view));
  }
  // Project each elliptical cross section onto the camera axes. This avoids
  // fitting all the unused corners of a folded or diagonal path's world AABB.
  function envelopes(traces,factor){
    const e=view.elements,radius=new Vector3();
    for(const trace of traces||[]){
      for(const {points,angle,at} of layout.mapTrace(trace)){
        const sin=Math.sin(angle),cos=Math.cos(angle);
        for(const [z,t,s=t] of points){
          const {x,y}=at(z);
          vertical=Math.max(vertical,axisHeight+s*factor*layout.scale);
          point.set(x,axisHeight,y).applyMatrix4(view);
          radius.set(Math.hypot(t*(cos*e[8]-sin*e[0]),s*e[4]),
            Math.hypot(t*(cos*e[9]-sin*e[1]),s*e[5]),
            Math.hypot(t*(cos*e[10]-sin*e[2]),s*e[6])).multiplyScalar(factor*layout.scale);
          bounds.union(box.setFromCenterAndSize(point,radius.multiplyScalar(2)));
        }
      }
    }
  }
  envelopes(model.widths,1);
  if(model.showGuide)envelopes(model.beams,model.magnification??1);
  return {bounds,vertical};
}

// The camera is independent of the solver's millimetre transform. Store a
// fitted frame until an explicit view change, so panning, orbiting, resizing
// and live slides never need to rebuild the experiment.
export function createTableCamera(onViewChange){
  const camera=new OrthographicCamera();
  const target=new Vector3(),eye=new Vector3(),right=new Vector3(),up=new Vector3();
  let width=0,height=0,px=1,zoom=1,azimuth,elevation;
  let board=boardSize,layout,model,frame,manual=false;
  function orient(){
    const ce=Math.cos(elevation);
    eye.set(Math.sin(azimuth)*ce,Math.sin(elevation),Math.cos(azimuth)*ce);
    camera.position.copy(eye);
    camera.lookAt(0,0,0);
    camera.position.set(0,0,0);
    camera.updateMatrixWorld();
    right.setFromMatrixColumn(camera.matrixWorld,0);
    up.setFromMatrixColumn(camera.matrixWorld,1);
  }
  function project(){
    if(!frame||!width||!height)return;
    const overview=frame.name==='board';
    // Leave space for the camera toolbar above and the status strip below.
    const margin=Math.min(height*.22,width<280?88:60);
    const base=Math.min(width*(overview ? .92 : .79)/frame.width,
      (height-2*margin)*(overview ? .99 : .88)/frame.height);
    px=base*zoom;
    camera.right=width/(2*px);
    camera.left=-camera.right;
    camera.top=height/(2*px);
    camera.bottom=-camera.top;
    // Compute near/far from the slab projected along the view direction.
    // Keep the depth range tight even at the table's far corners.
    const reach=(Math.abs(eye.x)*board.width+Math.abs(eye.z)*board.depth)/2+
      Math.abs(eye.y)*frame.vertical+32;
    camera.position.copy(target).addScaledVector(eye,reach-target.dot(eye));
    camera.near=.1;
    camera.far=2*reach;
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
  }
  function fit(name='fit'){
    if(!layout)return;
    const changed=manual||frame?.name!==name;
    [azimuth,elevation]=presets[name];
    orient();
    const {bounds,vertical}=projectedBounds(layout,model,camera.matrixWorldInverse,name==='board');
    const span=bounds.getSize(new Vector3());
    bounds.getCenter(target).applyMatrix4(camera.matrixWorld);
    const empty=!layout.items.length&&!model.beams?.length&&model.min===model.max;
    frame={name,width:Math.max(span.x,empty?320:120),height:Math.max(span.y,94),vertical};
    manual=false;
    zoom=1;
    project();
    if(changed)onViewChange?.(name);
  }
  function hold(){
    if(!manual)onViewChange?.(null);
    manual=true;
  }
  function update(next,data,interacting){
    const reset=layout?.frame!==next.frame;
    layout=next;
    model=data;
    board=layout.board;
    if(!frame||(!interacting&&(reset||!manual)))fit(reset?'fit':frame?.name);
    else project();
  }
  function resize(w,h){
    width=w;
    height=h;
    project();
  }
  function orbit(dx,dy){
    hold();
    azimuth+=dx;
    elevation=clamp(elevation+dy,0,top);
    orient();
    project();
  }
  function pan(dx,dy){
    hold();
    const y=target.y;
    target.addScaledVector(right,-dx/px).addScaledVector(up,dy/px);
    // Slide the orbit pivot over the worktop, preserving the same screen
    // displacement. At grazing incidence pan vertically instead.
    if(eye.y>.1)target.addScaledVector(eye,(y-target.y)/eye.y);
    target.x=clamp(target.x,-board.width/2,board.width/2);
    target.z=clamp(target.z,-board.depth/2,board.depth/2);
    target.y=clamp(target.y,-16,frame.vertical);
    project();
  }
  function magnify(factor,x=0,y=0){
    if(!frame||!width||!height)return;
    const overview=Math.min(width,height)/Math.hypot(board.width,board.depth);
    const next=clamp(px*factor,overview*.7,Math.max(40,px/zoom*16));
    zoom*=next/px;
    // Zoom about the cursor or pinch midpoint, not the opposite side.
    pan(x*(px/next-1),y*(px/next-1));
  }
  function focusTrain(x,depth,angle,length){
    if(!frame||!width||!height)return;
    hold();
    // Look across the first leg rather than along the launch aperture.
    azimuth=-angle-.27;
    elevation=.28;
    orient();
    target.set(x,axisHeight,depth);
    const desired=Math.min(width*.77/(length+42),height/74);
    zoom=clamp(desired/(px/zoom),.1,32);
    project();
  }
  return {camera,update,fit,resize,orbit,pan,magnify,hold,focusTrain,
    get px(){return px;}};
}
