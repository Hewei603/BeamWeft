import {
  AdditiveBlending, Box3, BoxGeometry, CanvasTexture, Color, DirectionalLight, DoubleSide,
  EdgesGeometry, Group, HemisphereLight, LineBasicMaterial, LineSegments, MathUtils, Matrix4,
  Mesh, MeshBasicMaterial, PlaneGeometry, Ray, Raycaster, Scene, ShaderMaterial,
  Vector2, Vector3, WebGLRenderer,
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
export function spatialLayout(model,previous,darkroom=false) {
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
  const board=darkroom?{width:gridPitch*28,depth:gridPitch*16}:{...boardSize};
  const margin=darkroom?54:23;
  // Grow the slab in whole grid pitches if optics extend beyond the footprint.
  const expand=(x,y)=>{
    board.width=Math.max(board.width,2*gridPitch*Math.ceil((Math.abs(x)+margin)/gridPitch));
    board.depth=Math.max(board.depth,2*gridPitch*Math.ceil((Math.abs(y)+margin)/gridPitch));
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

function buildDeepSpace() {
  // Camera-ray driven fullscreen Milky Way & pinpoint starfield (zero OrthographicCamera far-clipping!)
  const uniforms = {
    uRight: { value: new Vector3(1, 0, 0) },
    uUp: { value: new Vector3(0, 1, 0) },
    uForward: { value: new Vector3(0, 0, -1) },
    uAspect: { value: 1.6 },
    uTime: { value: 0 },
  };
  const sky = new Mesh(
    new PlaneGeometry(2, 2),
    new ShaderMaterial({
      uniforms,
      depthTest: false,
      depthWrite: false,
      vertexShader: `
        varying vec2 vNdc;
        void main() {
          vNdc = position.xy;
          gl_Position = vec4(position.xy, 0.9999, 1.0);
        }
      `,
      fragmentShader: `
        uniform vec3 uRight;
        uniform vec3 uUp;
        uniform vec3 uForward;
        uniform float uAspect;
        uniform float uTime;
        varying vec2 vNdc;

        float hash13(vec3 p) {
          p = fract(p * 0.1031);
          p += dot(p, p.zyx + 31.32);
          return fract((p.x + p.y) * p.z);
        }
        vec3 hash33(vec3 p) {
          p = fract(p * vec3(0.1031, 0.1030, 0.0973));
          p += dot(p, p.yxz + 33.33);
          return fract((p.xxy + p.yxx) * p.zyx);
        }
        float noise(vec3 x) {
          vec3 i = floor(x);
          vec3 f = fract(x);
          f = f * f * (3.0 - 2.0 * f);
          return mix(
            mix(mix(hash13(i + vec3(0,0,0)), hash13(i + vec3(1,0,0)), f.x),
                mix(hash13(i + vec3(0,1,0)), hash13(i + vec3(1,1,0)), f.x), f.y),
            mix(mix(hash13(i + vec3(0,0,1)), hash13(i + vec3(1,0,1)), f.x),
                mix(hash13(i + vec3(0,1,1)), hash13(i + vec3(1,1,1)), f.x), f.y), f.z);
        }
        float fbm(vec3 p) {
          float v = 0.0, a = 0.5;
          for (int i = 0; i < 5; i++) {
            v += a * noise(p);
            p = p * 2.03 + vec3(11.3, 7.1, 5.9);
            a *= 0.5;
          }
          return v;
        }
        vec3 starLayer(vec3 d, float scale, float density, float sharp, float twinkle) {
          vec3 p = d * scale;
          vec3 id = floor(p);
          vec3 f = fract(p) - 0.5;
          vec3 h = hash33(id);
          if (h.z < density) return vec3(0.0);
          vec3 offset = (h - 0.5) * 0.68;
          float dist = length(f - offset);
          float star = exp(-dist * dist * sharp);
          float tw = 0.86 + 0.14 * sin(uTime * (0.9 + h.x * 2.2) + h.y * 40.0) * twinkle;
          vec3 col = mix(vec3(0.76, 0.88, 1.0), vec3(1.0, 0.94, 0.85), smoothstep(0.35, 0.88, h.x));
          col = mix(col, vec3(0.68, 0.95, 0.93), smoothstep(0.82, 0.98, h.y) * 0.55);
          float mag = pow(fract(h.x * 17.3 + h.y * 9.1), 1.6);
          return col * star * (0.32 + 0.95 * mag) * tw;
        }

        void main() {
          // 3D observatory view ray rotating smoothly with the camera orbit
          vec3 d = normalize(uForward + uRight * (vNdc.x * uAspect * 0.54) + uUp * (vNdc.y * 0.54));

          // Graceful diagonal Milky Way band across the upper sky behind the floating optical bench
          vec3 gN = normalize(vec3(0.32, 0.80, -0.50));
          float lat = dot(d, gN);
          float band = exp(-lat * lat * 16.0);
          float fineBand = exp(-lat * lat * 54.0);
          vec3 coreDir = normalize(vec3(0.38, 0.18, -0.91));
          float core = exp(-dot(d - coreDir, d - coreDir) * 2.6);

          float cloud = fbm(d * 4.8 + vec3(1.7, -0.8, 2.3));
          float cloud2 = fbm(d * 10.2 + vec3(-3.1, 4.4, 1.2));
          float rift = smoothstep(0.38, 0.66, fbm(d * 8.4 + vec3(4.2, 2.1, -1.5)));
          float milk = band * smoothstep(0.24, 0.82, cloud) * (1.0 - 0.72 * rift * fineBand);
          float dustGlow = fineBand * smoothstep(0.42, 0.84, cloud2);

          // Bottom natural fade to pure obsidian pitch black so UI stays frameless
          float bottomFade = smoothstep(-0.92, 0.05, vNdc.y);

          // True linear-space colors (so <colorspace_fragment> gamma keeps deep velvet space, never gray haze!)
          vec3 space = mix(vec3(0.0008, 0.0011, 0.0018), vec3(0.0018, 0.0032, 0.0068), smoothstep(-0.25, 0.88, vNdc.y));
          vec3 silverMilk = vec3(0.022, 0.036, 0.068) * milk * 1.15;
          vec3 cyanVeil = vec3(0.009, 0.040, 0.058) * (milk * 0.55 + dustGlow * 0.75) * (0.45 + 0.55 * core);
          vec3 warmCore = vec3(0.055, 0.042, 0.034) * core * band * cloud * 0.85;

          // 3 crisp multi-scale star layers in linear space (razor-sharp pinpoint stars concentrated in Milky Way)
          float galBoost = 1.0 - 0.14 * band;
          vec3 stars = vec3(0.0);
          stars += starLayer(d, 56.0, 0.905 * galBoost, 760.0, 1.0) * 1.45;
          stars += starLayer(d, 114.0, 0.922 * galBoost, 960.0, 0.7) * 0.72;
          stars += starLayer(d, 205.0, 0.942 - 0.10 * band, 1120.0, 0.35) * 0.32;

          vec3 col = space + (silverMilk + cyanVeil + warmCore + stars) * (0.12 + 0.88 * bottomFade);
          col = mix(vec3(0.0007, 0.0009, 0.0014), col, smoothstep(-1.0, -0.32, vNdc.y));
          gl_FragColor = vec4(col, 1.0);
          #include <colorspace_fragment>
        }
      `,
    })
  );
  sky.frustumCulled = false;
  sky.renderOrder = -1000;
  sky.userData.spaceUniforms = uniforms;
  return sky;
}

function renderSpotTexture(measurement, hexColor) {
  const grid = measurement?.intensity?.density_w_per_mm2;
  if (!Array.isArray(grid) || !grid.length || !Array.isArray(grid[0])) return null;
  const rows = grid.length, cols = grid[0].length;
  let peak = 0, peakR = Math.floor(rows / 2), peakC = Math.floor(cols / 2);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const v = Number(grid[r][c]);
      if (Number.isFinite(v) && v > peak) {
        peak = v;
        peakR = r;
        peakC = c;
      }
    }
  }
  if (peak <= 0) return null;
  // Auto-crop tightly around the peak so thin 200-300 um beams glow vividly on the 3D receiver glass
  let minR = peakR, maxR = peakR, minC = peakC, maxC = peakC;
  const thresh = peak * 0.02;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      if (Number(grid[r][c]) >= thresh) {
        if (r < minR) minR = r;
        if (r > maxR) maxR = r;
        if (c < minC) minC = c;
        if (c > maxC) maxC = c;
      }
    }
  }
  const halfSpan = Math.max(4, Math.ceil(Math.max(maxR - minR, maxC - minC) * 1.15));
  const r0 = Math.max(0, peakR - halfSpan), r1 = Math.min(rows - 1, peakR + halfSpan);
  const c0 = Math.max(0, peakC - halfSpan), c1 = Math.min(cols - 1, peakC + halfSpan);
  const spanR = Math.max(1, r1 - r0), spanC = Math.max(1, c1 - c0);

  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  const img = ctx.createImageData(size, size);
  const tint = new Color(hexColor || '#a855f7');
  const tr = Math.round(tint.r * 255), tg = Math.round(tint.g * 255), tb = Math.round(tint.b * 255);
  for (let y = 0; y < size; y++) {
    const gr = Math.min(rows - 1, r0 + Math.floor((y / size) * spanR));
    for (let x = 0; x < size; x++) {
      const gc = Math.min(cols - 1, c0 + Math.floor((x / size) * spanC));
      const norm = Math.max(0, Math.min(1, Number(grid[gr][gc] || 0) / peak));
      // Soft radial mask near edges of the receiver glass
      const dx = (x / size - 0.5) * 2, dy = (y / size - 0.5) * 2;
      const edgeFade = Math.max(0, 1 - Math.pow(dx * dx + dy * dy, 2));
      const glow = Math.pow(norm, 0.42) * edgeFade;
      const core = Math.pow(norm, 1.8);
      const idx = (y * size + x) * 4;
      img.data[idx] = Math.min(255, Math.round(tr * (1 - core * 0.82) + 255 * core * 0.82));
      img.data[idx + 1] = Math.min(255, Math.round(tg * (1 - core * 0.82) + 255 * core * 0.82));
      img.data[idx + 2] = Math.min(255, Math.round(tb * (1 - core * 0.82) + 255 * core * 0.82));
      img.data[idx + 3] = Math.min(255, Math.round(glow * 255));
    }
  }
  ctx.putImageData(img, 0, 0);
  const tex = new CanvasTexture(canvas);
  tex.needsUpdate = true;
  return tex;
}

export function createViewer(parent,tooltip,lightMode,callbacks,options={}) {
  const darkroom = Boolean(options?.darkroom) && !lightMode;
  const renderer=new WebGLRenderer({antialias:true,alpha:true,powerPreference:'low-power'});
  const canvas=renderer.domElement;
  canvas.tabIndex=0;
  canvas.setAttribute('aria-label',callbacks.current.description);
  parent.appendChild(canvas);
  const scene=new Scene();
  let deepSpace=null;
  if (darkroom) {
    deepSpace = buildDeepSpace();
    scene.add(deepSpace);
    scene.add(new HemisphereLight(0xcfe8f5, 0x151a22, 0.72),
      light(0xfff4e4, 1.45, -3, 6, 2), light(0x9bd7ff, 1.35, 4, 2.6, -3), light(0xc5d8f0, 0.52, -2, -1, 3));
  } else {
    scene.add(new HemisphereLight(0xffffff,0xc6b899,1.28),
      light(0xfff7ea,2.25,-3,6,2), light(0xcbe6ff,1.8,4,2,-3), light(0xe9efff,.74,-2,-1,3));
  }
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
    if(box)box.hidden=!optic||!!gesture;
    if(!optic||!!gesture)return;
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
      if(t===1){
        activity.move=false;
        if(!box)activity=null;
      }
      else schedule();
    }
    if(box){
      const p=position();
      box.style.left=(1+p.x)*w/2+'px';
      box.style.top=(1-p.y)*h/2+'px';
      box.style.width=clamp(view.px*(optic.width+27),42,w*.68)+'px';
      box.style.height=clamp(view.px*44,54,h*.72)+'px';
    }
  }
  let probe=null;
  let remoteProbe=null;
  let spotGroup=null;
  let spotPayload=null;
  let ignitionStart=null;
  let ambientFlow=false;
  let flowStart=performance.now();
  let inspectActive=false;
  let inspectTarget=null;
  const spotCurrent=new Vector2(0,0);
  let spotGainCurrent=0;
  function rebuildReceiverSpots() {
    if (spotGroup) {
      spotGroup.traverse((obj) => {
        if (obj.material?.map) obj.material.map.dispose();
      });
      disposeTree(spotGroup);
      spotGroup = null;
    }
    if (!darkroom || !layout || !spotPayload?.length) return;
    const probes = layout.items.filter((i) => i.kind === 'probe');
    if (!probes.length) return;
    const group = new Group();
    const used = new Set();
    for (const spot of spotPayload) {
      const target =
        (spot.planeUid && probes.find((p) => !used.has(p.key) && String(p.key).includes('probe:' + spot.planeUid))) ||
        probes.find((p) => !used.has(p.key) && String(p.key).includes(spot.uid)) ||
        (spot.stageUid && [...probes].reverse().find((p) => !used.has(p.key) && String(p.key).includes(spot.stageUid))) ||
        probes.find((p) => !used.has(p.key) && p.terminal) ||
        [...probes].reverse().find((p) => !used.has(p.key));
      if (!target) continue;
      used.add(target.key);
      const tex = renderSpotTexture(spot.measurement, spot.color);
      if (!tex) continue;
      const mat = new MeshBasicMaterial({
        map: tex,
        transparent: true,
        blending: AdditiveBlending,
        depthWrite: false,
        side: DoubleSide,
      });
      const quad = new Mesh(new PlaneGeometry(22, 22), mat);
      const local = new Matrix4().makeTranslation(0.28, axisHeight, 0).multiply(new Matrix4().makeRotationY(Math.PI / 2));
      quad.applyMatrix4(local.premultiply(target.pose));
      quad.renderOrder = 6;
      group.add(quad);
    }
    if (group.children.length) {
      spotGroup = group;
      scene.add(spotGroup);
    }
  }
  function setReceiverSpots(spots) {
    spotPayload = Array.isArray(spots) && spots.length ? spots : null;
    rebuildReceiverSpots();
    schedule();
  }
  function setInspectionLight(active, stageUid = null) {
    inspectActive = Boolean(active);
    inspectTarget = stageUid || null;
    schedule();
  }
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
  function focusOptic(key){
    if(!layout)return;
    const optic=layout.items.find(i=>i.key===key)||layout.items.find(i=>String(i.key).startsWith(key+':'));
    if(!optic)return;
    cancel();
    activity={key:optic.key,box:null,move:true};
    schedule();
  }
  function triggerIgnition(){
    if(globalThis.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches)return;
    ignitionStart=performance.now();
    schedule();
  }
  function setAmbientFlow(enabled){
    const next=Boolean(enabled)&&!globalThis.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
    if(ambientFlow===next)return;
    ambientFlow=next;
    flowStart=performance.now();
    schedule();
  }
  function projectPlaneTarget(target){
    const {channel,z,marker}=target;
    const legs=model?.routes3d?.[channel.pathUid]||[];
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
    target.segments=legs.filter(row=>row.end>=channel.start&&row.start<=channel.end)
      .map(row=>[project(row,Math.max(channel.start,row.start)),project(row,Math.min(channel.end,row.end))]);
  }
  function projectProbe(){
    projectPlaneTarget(probe);
  }
  function setProbe(channel,z,marker){
    probe=channel?{channel,z,marker}:null;
    // Updating the readout does not need a WebGL draw.
    if(probe&&layout&&w&&h)projectProbe();
  }
  function setRemoteProbe(channel,z,marker){
    remoteProbe=channel&&marker?{channel,z,marker}:null;
    if(remoteProbe&&layout&&w&&h)projectPlaneTarget(remoteProbe);
    schedule();
  }
  function render(){
    frame=null;
    if(!w||!h||closed||failed||!layout)return;
    try{
      const now=performance.now();
      const dragging=gesture?.dragged&&gesture.kind==='slide';
      const item=dragging||gesture?.kind==='select'?gesture.item:hover||layout.items.find(i=>i.key===selected);
      show(item,dragging?gesture.dx:0);
      if(activity)projectActivity();
      if(probe)projectProbe();
      if(remoteProbe)projectPlaneTarget(remoteProbe);
      beams.visible=!hidden;
      guide.visible=beams.visible&&model.showGuide;
      const reference=model.stale||(dragging&&Math.abs(slideOffset(layout,gesture))>1e-8);
      let igniteVal=2.0;
      let keepAnimating=false;
      if(ignitionStart!==null){
        const u=Math.min(1,(now-ignitionStart)/880);
        const eased=1-Math.pow(1-u,2.4);
        igniteVal=-0.08+eased*1.54;
        if(u>=1){
          ignitionStart=null;
          igniteVal=2.0;
        }else{
          keepAnimating=true;
        }
      }
      const flowActive=ambientFlow&&!hidden&&!document.hidden&&beams.children.length>0;
      const flowSec=(now-flowStart)/1000;
      // Update overhead non-humanoid darkroom inspection light-field on the breadboard
      const worktopU = hardware?.root?.userData?.worktopUniforms;
      let spotMoving = false;
      if (worktopU) {
        let tx = 0, tz = 0;
        const targetGain = inspectActive ? 1.0 : (darkroom && ambientFlow ? 0.32 : 0.0);
        if (inspectTarget && layout.items.length) {
          const hit = layout.items.find((i) => String(i.key).startsWith(inspectTarget + ':') && i.kind !== 'source')
            || layout.items.find((i) => String(i.key).startsWith(inspectTarget + ':'));
          if (hit) { tx = hit.x; tz = hit.depth; }
        } else if (inspectActive && layout.items.length) {
          const sweep = 0.5 + 0.5 * Math.sin(flowSec * 0.85);
          const first = layout.items[0], last = layout.items[layout.items.length - 1];
          tx = first.x + (last.x - first.x) * sweep;
          tz = first.depth + (last.depth - first.depth) * sweep;
          spotMoving = true;
        }
        spotCurrent.lerp(new Vector2(tx, tz), inspectActive ? 0.08 : 0.04);
        spotGainCurrent += (targetGain - spotGainCurrent) * 0.08;
        worktopU.spotXZ.value.copy(spotCurrent);
        worktopU.spotGain.value = spotGainCurrent;
        if (Math.abs(targetGain - spotGainCurrent) > 0.01) spotMoving = true;
      }
      for(const group of [beams,guide]){
        for(const mesh of group.children){
          const u=mesh.material.uniforms;
          u.visibility.value=reference ? .42 : 1;
          if(u.ignite)u.ignite.value=igniteVal;
          if(u.flowTime)u.flowTime.value=flowSec;
          if(u.flowGain)u.flowGain.value=flowActive ? (inspectActive ? .36 : .24) : 0;
        }
      }
      if (deepSpace) {
        const su = deepSpace.userData.spaceUniforms;
        if (su) {
          su.uRight.value.setFromMatrixColumn(camera.matrixWorld, 0).normalize();
          su.uUp.value.setFromMatrixColumn(camera.matrixWorld, 1).normalize();
          su.uForward.value.setFromMatrixColumn(camera.matrixWorld, 2).multiplyScalar(-1).normalize();
          su.uAspect.value = w && h ? w / h : 1.6;
          su.uTime.value = flowActive ? flowSec : 0;
        }
        deepSpace.visible = ambientFlow || darkroom;
      }
      renderer.render(scene,camera);
      if(keepAnimating||flowActive||spotMoving)schedule();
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
      if(!unchanged)layout=spatialLayout(next,previous,darkroom);
      hover=layout.items.find(i=>i.key===hover?.key);
      if(!isSame&&!hardware?.reposition(layout.items,layout.board)){
        const prepared=buildHardware(layout.items,lightMode,layout.board,darkroom);
        disposeTree(hardware?.root);
        hardware=prepared;
        scene.add(hardware.root);
        rebuildReceiverSpots();
      }
      if(gesture?.slide)hardware.shift(gesture.item.key,slideOffset(layout,gesture));
      const remap=reset||previous.frame!==layout.frame;
      const widthsChanged=remap||!sameTraces(next.widths,model.widths);
      const guideChanged=remap||next.magnification!==model.magnification||!sameTraces(next.beams,model.beams);
      if(widthsChanged){
        const prepared=buildBeams(next.widths,layout.axis,lightMode,layout.scale,false,layout.mapTrace,darkroom);
        disposeTree(beams);
        beams=prepared;
        scene.add(beams);
      }
      if(guideChanged){
        const prepared=buildBeams(next.beams,layout.axis,lightMode,layout.scale*next.magnification,true,layout.mapTrace,darkroom);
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
      if (deepSpace) {
        const su = deepSpace.userData.spaceUniforms;
        if (su) {
          su.uRight.value.setFromMatrixColumn(camera.matrixWorld, 0).normalize();
          su.uUp.value.setFromMatrixColumn(camera.matrixWorld, 1).normalize();
          su.uForward.value.setFromMatrixColumn(camera.matrixWorld, 2).multiplyScalar(-1).normalize();
          su.uAspect.value = w && h ? w / h : 1.6;
          su.uTime.value = 0;
        }
        deepSpace.visible = ambientFlow || darkroom;
      }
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
  return {
    update,command,dispose,snapshot,trackActivity,focusChannel,focusOptic,
    triggerIgnition,setAmbientFlow,setProbe,setRemoteProbe,setReceiverSpots,setInspectionLight,
    probeSegments:()=>probe?.segments||[],
  };
}

