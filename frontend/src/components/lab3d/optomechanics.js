import {
  BoxGeometry, BufferGeometry, Color, CylinderGeometry, DoubleSide, Float32BufferAttribute,
  Group, InstancedMesh, LatheGeometry, Mesh, MeshBasicMaterial, MeshPhongMaterial,
  Object3D, PlaneGeometry, ShaderMaterial, Vector2,
} from 'three';

// Visual units are local to the drawing. Longitudinal coordinates share an affine
// map with the solver. Mounts, sockets and glass are intentionally schematic.
export const axisHeight = 38;
const halfTurn = Math.PI / 2;
// The 640 × 400 grid is procedural. Even at full extent the slab needs just
// three meshes, with the same pitch and origin at every magnification.
export const gridPitch=12;
export const boardSize={width:gridPitch*640,depth:gridPitch*400};

const vertexShader = `
  varying vec2 xy;
  varying vec3 worldPos;
  void main(){
    xy = uv - 0.5;
    vec4 p = vec4(position, 1.);
    #ifdef USE_INSTANCING
      p = instanceMatrix * p;
    #endif
    vec4 wp = modelMatrix * p;
    worldPos = wp.xyz;
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

function worktop(light,{width,depth},darkroom=false) {
  const group = new Group();
  const body = new Mesh(
    new BoxGeometry(width-.1,8,depth-.1),
    new MeshPhongMaterial({color:light ? 0x858380 : (darkroom ? 0x0b0e12 : 0x313337), specular:darkroom ? 0x2a3542 : 0x666667})
  );
  body.position.y = -4.15;
  group.add(body);
  // All tapped holes, the bevel and directional brushed finish share a single
  // surface. Fade subpixel holes as the board rotates towards edge-on.
  const topMat = new ShaderMaterial({
    vertexShader,
    uniforms:{
      light:{value:light ? 1 : 0},
      darkroom:{value:darkroom && !light ? 1 : 0},
      grid:{value:new Vector2(width/gridPitch,depth/gridPitch)},
      spotXZ:{value:new Vector2(0,0)},
      spotGain:{value:0},
    },
    fragmentShader:`
      uniform float light;
      uniform float darkroom;
      uniform vec2 grid;
      uniform vec2 spotXZ;
      uniform float spotGain;
      varying vec2 xy;
      varying vec3 worldPos;
      void main() {
        vec2 t = xy * grid;
        vec2 cell = fract(t) - .5;
        float r = length(cell);
        vec2 footprint = max(fwidth(t),vec2(.0001));
        float pitch = max(footprint.x,footprint.y);
        float grain = fract(sin(dot(floor(t*vec2(6.,310.)),vec2(9.21,65.26))) * 732.5);
        vec3 stdBase = mix(vec3(.088,.098,.112),vec3(.50,.489,.46),light);
        vec3 base = mix(stdBase, vec3(.024,.029,.036), darkroom);
        vec2 local = t*vec2(.036,.06);
        float radialFade = mix(.82 + .24/(1.+dot(xy*2.4,xy*2.4)), 1., light);
        base *= radialFade * (.91 + .26*xy.y - .12*xy.x + .09/(1.+dot(local,local))
          + .075*(grain-.5)*(1.-smoothstep(.08,.24,pitch)));
        vec2 edge = grid*.5 - abs(t);
        float b = min(edge.x,edge.y);
        base *= 1. + mix(.42,.62,light)*(1. - smoothstep(.02,.10,b));
        float aa = max(.008, fwidth(r)*.55);
        float fade = 1. - smoothstep(.11, .57, pitch);
        // At overview distances, replace subpixel holes with a faint
        // ten-pitch grid. Both layers remain anchored to the same origin.
        vec2 major = abs(fract(t*.1+.5)-.5)*10./footprint;
        float line = 1.-smoothstep(.0,1.,min(major.x,major.y));
        base = mix(base, base + mix(vec3(.04,.04,.04), vec3(-.06), light), .42*line*(1.-fade)*(1.-smoothstep(2.,6.,pitch)));
        float lip = 1. - smoothstep(.168-aa, .168+aa, r);
        float fill = 1. - smoothstep(.127-aa, .127+aa, r);
        float glint = clamp(.48 - cell.y*2.5 + cell.x,0.,1.);
        vec3 bevel = mix(.12 * base, mix(mix(2.15, 2.85, darkroom), 2.65, light) * base, glint);
        vec3 result = mix(base, bevel, lip*fade);
        result = mix(result, mix(vec3(.009,.012,.013), vec3(.004,.006,.008), darkroom)+.046*light, fill*fade);
        // Subtle overhead darkroom inspection light-field tracking AI attention (zero geometry overhead)
        if (spotGain > 0.001) {
          float d2 = dot(worldPos.xz - spotXZ, worldPos.xz - spotXZ);
          float pool = exp(-d2 / (115.0 * 115.0));
          float ring = exp(-pow((sqrt(d2) - 56.0) / 14.0, 2.0)) * 0.22;
          result += (vec3(.042, .088, .086) * pool + vec3(.055, .145, .135) * lip * fade * pool + vec3(.05, .12, .11) * ring) * spotGain;
        }
        gl_FragColor = vec4(result,1.);
        #include <colorspace_fragment>
      }
    `
  });
  const top = new Mesh(new PlaneGeometry(width,depth), topMat);
  top.rotation.x = -halfTurn;
  group.add(top);
  const rim = new Mesh(
    new BoxGeometry(width + (darkroom ? 1.4 : 0), darkroom ? 1.1 : .54, depth + (darkroom ? 1.4 : 0)),
    new MeshPhongMaterial({color:darkroom ? 0x455669 : 0x899097, specular:darkroom ? 0x9fc4dc : 0x222222, shininess:darkroom ? 60 : 12})
  );
  rim.position.y = darkroom ? -.58 : -.31;
  group.add(rim);
  group.userData.worktopUniforms = topMat.uniforms;
  return group;
}

function tube(ratio, detail) {
  const profile = [[ratio,-.5],[.963,-.5],[1,-.46],[1,.46],[.963,.5],[ratio,.5],[ratio,-.5]];
  return new LatheGeometry(profile.map(v=>new Vector2(...v)),detail);
}

function contact() {
  return new ShaderMaterial({
    transparent:true, depthWrite:false, vertexShader,
    fragmentShader:`
      varying vec2 xy;
      void main(){
        float alpha = pow(1. - smoothstep(.06,.5,length(xy)),1.8)*.8;
        gl_FragColor = vec4(.015,.017,.018,alpha);
        #include <colorspace_fragment>
      }
    `
  });
}

const black=0x272b30, edge=0x474d55, steel=0xc1c6cb, dark=0x15191c, copper=0xce8044;

// Collect instances by shared shape and finish. Each piece knows its batch
// index, so one drag only translates the affected matrices.
export function buildHardware(items,light,board=boardSize,darkroom=false) {
  const root = worktop(light,board,darkroom);
  const dense = items.length>64;
  const n = dense ? 16 : 40;
  const opaque = new MeshPhongMaterial({specular:0x515760, shininess:35});
  const glass = new MeshPhongMaterial({specular:0xeeffff, shininess:18, transparent:true,
    opacity:.47, depthWrite:false, side:DoubleSide, forceSinglePass:true});
  const batches = new Map();
  const batch = (shape,material=opaque)=>{
    const data = {shape,material,entries:[]};
    batches.set(shape,data);
    return data;
  };
  const box = batch(new BoxGeometry());
  const body = batch(new CylinderGeometry(1,1,1,n));
  const screw = batch(new CylinderGeometry(1,1,1,8));
  const bore = batch(tube(.79,n));
  const trim = batch(tube(.952,n),new MeshBasicMaterial());
  const barrel = batch(tube(.94,n));
  const lens = batch(new CylinderGeometry(1,1,1,n),glass);
  const window = batch(new BoxGeometry(),glass);
  const plane = batch(new PlaneGeometry(),new MeshBasicMaterial({transparent:true,
    opacity:.14,side:DoubleSide,forceSinglePass:true,depthWrite:false}));
  const shadow = batch(new PlaneGeometry(),contact());
  const locations = new Map();
  let parts, pose, stretch;
  const add = (type,colour,x,y,z,a,b,c,rz=0,rx=0,ry=0)=>{
    const piece = new Object3D();
    piece.position.set(x*stretch,y,z);
    piece.rotation.set(rx,ry,rz);
    piece.scale.set(a,b,c);
    piece.updateMatrix();
    piece.matrix.premultiply(pose);
    const entry={colour,matrix:piece.matrix, index:type.entries.length, type};
    type.entries.push(entry);
    parts.push(entry);
  };
  const block = (colour,x,y,z,w,h,d,shape=box)=>add(shape,colour,x,y,z,w*stretch,h,d);
  const shaft = (colour,x,y,z,r,length,shape=body)=>add(shape,colour,x,y,z,r,length*stretch,r,halfTurn);
  const post = (colour,y,r,h,shape=body)=>add(shape,colour,0,y,0,r*stretch,h,r);

  function stand() {
    add(shadow,0,0,.035,1.3,46*stretch,64,1,0,-halfTurn);
    block(black,0,1.1,0,16,2.2,30);
    block(edge,0,2.32,0,15,.26,29);
    for(const sign of [-1,1]){
      add(screw,steel,0,2.72,11*sign,1.94*stretch,.57,1.94);
      add(screw,dark,0,3,11*sign,1.03*stretch,.08,1.03);
    }
    post(dark,3.6,7.3,2.3);
    post(black,9.4,5.8,11);
    post(edge,13.7,6.15,2.2);
    post(steel,19.6,3.37,9.8);
    add(screw,black,0,10.5,6.6,2.4,4,2.4,0,halfTurn);
    add(screw,edge,0,10.5,8.72,1.99,.52,1.99,0,halfTurn);
    post(black,22.6,5.2,2);
  }
  for(const item of items){
    parts=[];
    locations.set(item.key,{parts,item});
    pose=item.pose;
    stretch = item.stretch;
    const h = axisHeight;
    if(item.kind==='source' && item.emitter){
      // Symbolic launch aperture. The front rim ends exactly at the input plane.
      // Reuse existing batches so emitters need no extra material or draw pass.
      block(black,-12,1.3,0,17,2.6,22);
      block(edge,-12,2.85,0,16,.5,21);
      add(body,black,-12,9.3,0,4.6,12.5,4.6);
      add(body,steel,-12,22,0,2.7,13.2,2.7);
      block(black,-12,h-8.5,0,11,4.6,11);
      shaft(dark,-12,h,0,8.2,14);
      for(const x of [-18.5,-16,-13.5,-11,-8.5,-6])shaft(edge,x,h,0,8.8,.85);
      shaft(0x458e8d,-6,h,0,8.85,1.3);
      shaft(black,-2.5,h,0,6.1,5);
      shaft(steel,-.7,h,0,5.8,1.4,bore);
      shaft(0x77d4cd,-.28,h,0,3.8,.54,lens);
      continue;
    }
    if(item.kind==='source' || item.kind==='probe'){
      const ink=item.terminal?(light?0x92530c:0xffc676):(light?0x2d685f:0xa3d8d1);
      add(plane,ink,0,h,0,27,27,1,0,0,halfTurn);
      for(const sign of [-1,1]){
        block(ink,0,h+13.5*sign,0,.26,.24,27.2);
        block(ink,0,h,13.5*sign,.26,27.2,.24);
        for (const side of [-1,1]){
          block(ink,0,h+12.8*sign,12.1*side,.5,1.1,3.3);
          block(ink,0,h+12.1*sign,12.8*side,.5,3.3,1.1);
        }
      }
      continue;
    }
    stand();
    const length=Math.max(item.length/stretch,1.35);
    switch(item.kind){
      case 'crystal': {
        const span=Math.max(10,length);
        block(dark,0,h-12,0,span+1.6,5.5,24);
        block(copper,0,h-8,0,span,4,23);
        block(copper,0,h+8,0,span,4,23);
        for (const sign of [-1,1]){
          block(0xa06539,0,h,8.85*sign,span,12,5.3);
          add(screw,steel,0,h+10.5,8.9*sign,1.95*stretch,1.2,1.95);
          add(screw,dark,0,h+11.13,8.9*sign,.83*stretch,.1,.83);
        }
        if (Array.isArray(item.segments) && item.segments.length > 1) {
          for (const seg of item.segments) {
            const segColor = seg.role === 'gain' || seg.role === 'active' ? 0x4fd4a4 : 0xb5e8ec;
            block(segColor, seg.offsetRatio * length, h, 0, Math.max(0.4, seg.lengthRatio * length), 11.88, 11.88, window);
          }
        } else {
          block(0x7ccfb7,0,h,0,length,11.88,11.88,window);
        }
        break;
      }
      case 'mirror':
        for(const s of [-1,1]){
          for(const r of [-1,1]){
            block(edge,s*3,h,13*r,3.8,30,4.2);
            block(black,s*3,h+13*r,0,3.8,4,22);
          }
          shaft(black,s*3,h,0,13,4,bore);
          shaft(steel,0,h+12.6,12*s,1.27,16,screw);
          shaft(edge,8.1,h+12.6,12*s,2.35,4.1,screw);
          shaft(steel,10.5,h+12.6,12*s,2,.8,screw);
        }
        shaft(0x719ba4,0,h,0,10.6,Math.max(length,10),lens);
        shaft(0xa0e2ed,0,h,0,10.5,10.3,trim);
        break;
      case 'grating':
      case 'plate':
        block(black,0,h-13,0,11,3.7,29);
        block(0x7acee6,0,h,0,length,24,24,window);
        for(const s of [-1,1])block(edge,0,h,12*s,5,25,1.2);
        if(item.kind==='grating'&&!dense){
          for(let z=-10; z<11; z+=2)block(steel,-length/2,h,z,.1,24,.27);
        }
        break;
      default: {
        const depth = Math.max(length+1,6);
        shaft(black,0,h,0,15,depth,bore);
        for(const s of [-1,1]){
          shaft(edge,s*(depth*.5-.65),h,0,15.3,1.2,barrel);
          shaft(0x88929b,s*(depth*.5),h,0,12.35,.3,trim);
        }
        if(item.kind==='lens'){
          shaft(0x55b9cd,0,h,0,12,Math.max(2.6,length),lens);
          shaft(0x85d0df,0,h,0,12.04,Math.max(2.8,length+.3),trim);
        }else if(item.kind==='aperture'){
          shaft(dark,0,h,0,12,1,bore);
          shaft(black,0,h,0,9.5,1,bore);
          block(edge,0,h+16,0,2.4,5,2.4);
        }
      }
    }
  }
  for(const type of batches.values()){
    if(!type.entries.length){type.shape.dispose();continue;}
    const mesh=new InstancedMesh(type.shape,type.material,type.entries.length);
    type.mesh=mesh;
    mesh.frustumCulled=false;
    for(const {index,colour,matrix} of type.entries){
      mesh.setMatrixAt(index,matrix);
      if(colour)mesh.setColorAt(index,new Color(colour));
    }
    root.add(mesh);
  }
  function shift(key,dx){
    const group=locations.get(key);
    if(!group)return;
    for(const {type,index,matrix} of group.parts){
      type.mesh.setMatrixAt(index,matrix);
      type.mesh.instanceMatrix.array[index*16+12]+=dx*group.item.along.x;
      type.mesh.instanceMatrix.array[index*16+14]+=dx*group.item.along.z;
      type.mesh.instanceMatrix.needsUpdate=true;
    }
  }
  // A solver refresh during a slide changes the pose, not the hardware.
  // Keep the batches and update only the translated mounts' base matrices.
  function reposition(next,slab) {
    if(board.width!==slab.width||board.depth!==slab.depth||locations.size!==next.length)return false;
    for(const item of next){
      const old=locations.get(item.key)?.item;
      if(!old||old.kind!==item.kind||old.terminal!==item.terminal||old.emitter!==item.emitter||
         old.normal!==item.normal||old.stretch!==item.stretch||
         Math.abs(old.length-item.length)>1e-8)return false;
    }
    for(const item of next){
      const group=locations.get(item.key);
      const dx=item.x-group.item.x, dz=item.depth-group.item.depth;
      group.item=item;
      if(!dx&&!dz)continue;
      for(const {type,index,matrix} of group.parts){
        matrix.elements[12]+=dx;
        matrix.elements[14]+=dz;
        type.mesh.setMatrixAt(index,matrix);
        type.mesh.instanceMatrix.needsUpdate=true;
      }
    }
    return true;
  }
  return {root,shift,reposition};
}

// Physical layer: T is in the tabletop plane, S is vertical. The optional
// translucent T guide has a separate scale and never widens this mesh.
export function buildBeams(beams,axis,light,scale=1,guide=false,mapTrace,darkroom=false) {
  const group=new Group();
  group.position.y=axisHeight;
  const xyz=[], rgb=[], radial=[], tangent=[], progress=[], indices=[];
  const n=16;
  let minZ=Infinity, maxZ=-Infinity;
  for(const beam of beams){
    for(const pt of beam.points||[]){
      if(Number.isFinite(pt[0])){
        if(pt[0]<minZ)minZ=pt[0];
        if(pt[0]>maxZ)maxZ=pt[0];
      }
    }
  }
  const spanZ=Math.max(1e-6, Number.isFinite(maxZ-minZ)?maxZ-minZ:1);
  const normZ=z=>Math.max(0,Math.min(1,(z-minZ)/spanZ));
  function addSegment({points,angle=0,at},tint){
    const cos=Math.cos(angle),sin=Math.sin(angle);
    let lastStart;
    for(let i=0;i<points.length;i++){
      const [z,t,s=t]=points[i];
      const prog=normZ(z);
      const {x,y:depth}=at?at(z):{x:axis(z),y:0};
      const start=xyz.length/3;
      const endpoint=i===0||i===points.length-1;
      const rings=endpoint&&points.length>1?2:1;
      for(let k=0;k<rings;k++){
        const cap=endpoint && k===rings-1;
        for(let j=0;j<n;j++){
          const y=Math.sin(j*2*Math.PI/n), d=Math.cos(j*2*Math.PI/n);
          xyz.push(x-sin*d*t*scale,y*s*scale,depth+cos*d*t*scale);
          radial.push(cap?1:0,y,d);
          tangent.push(cos,sin);
          progress.push(prog);
          rgb.push(...tint);
          if(i&&!cap){
            const a=start+j,b=start+(j+1)%n;
            const previous=lastStart+j, next=lastStart+(j+1)%n;
            indices.push(previous,next,a,next,b,a);
          }
        }
      }
      lastStart=start;
      if(endpoint){
        const centre=xyz.length/3;
        xyz.push(x,0,depth);
        radial.push(1,0,0);
        tangent.push(cos,sin);
        progress.push(prog);
        rgb.push(...tint);
        for(let j=0;j<n;j++)indices.push(centre,centre-n+j,centre-n+(j+1)%n);
      }
    }
  }
  for(const beam of beams){
    const tint=new Color(beam.color).toArray();
    for(const segment of mapTrace?mapTrace(beam):[beam])addSegment(segment,tint);
  }
  if(!indices.length)return group;
  const geometry=new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute(xyz,3));
  geometry.setAttribute('radial',new Float32BufferAttribute(radial,3));
  geometry.setAttribute('tangentXZ',new Float32BufferAttribute(tangent,2));
  geometry.setAttribute('progress',new Float32BufferAttribute(progress,1));
  geometry.setAttribute('tint',new Float32BufferAttribute(rgb,3));
  geometry.setIndex(indices);
  const shell=new Mesh(geometry,new ShaderMaterial({
    uniforms:{
      light:{value:light?1:0},
      darkroom:{value:darkroom&&!light?1:0},
      guide:{value:guide},
      visibility:{value:1},
      ignite:{value:2.0},
      flowTime:{value:0.0},
      flowGain:{value:0.0},
    },
    vertexShader:`
      attribute vec3 radial, tint;
      attribute vec2 tangentXZ;
      attribute float progress;
      varying vec3 colour;
      varying vec2 offset;
      varying float vProgress;
      void main(){
        vec3 v = (modelViewMatrix * vec4(-radial.z*tangentXZ.y,radial.y,radial.z*tangentXZ.x,0.)).xyz;
        vec3 a = (modelViewMatrix * vec4(tangentXZ.x,0.,tangentXZ.y,0.)).xyz;
        vec2 b = normalize(vec2(-a.y,a.x) + vec2(1e-7));
        offset = radial.x>.5 ? radial.yz : vec2(dot(v.xy,b),0.);
        colour = tint;
        vProgress = progress;
        gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);
      }
    `,
    fragmentShader:`
      varying vec3 colour;
      varying vec2 offset;
      varying float vProgress;
      uniform float light;
      uniform float darkroom;
      uniform bool guide;
      uniform float visibility;
      uniform float ignite;
      uniform float flowTime;
      uniform float flowGain;
      void main(){
        float k = dot(offset,offset);
        float fringe = smoothstep(.72,.98,k);
        float alpha = guide ? .10 + .36*exp(-k*3.8) + .22*fringe : .91;
        alpha = mix(alpha, guide ? (.18 + .54*exp(-k*2.8) + .26*fringe) : .98, darkroom);
        float highlight = guide ? (.18-.16*light)*exp(-k*6.) : (.56-.50*light)*exp(-k*2.1);
        highlight += darkroom * (guide ? .32*exp(-k*4.5) : .28*exp(-k*1.8));
        float head = smoothstep(ignite + .06, ignite - .09, vProgress);
        float wave = exp(-pow((vProgress - ignite) / .055, 2.0)) * step(ignite, 1.45);
        float drift = 1.0 + flowGain * (.55 * sin(vProgress * 34.0 - flowTime * 4.4) + .45 * cos(vProgress * 19.0 - flowTime * 2.6));
        float vis = visibility * mix(.14, 1.0, head) * drift;
        vec3 lit = mix(colour, vec3(.98,1.,.99), clamp(highlight + wave * .85, 0.0, 1.0));
        gl_FragColor = vec4(lit, clamp(alpha * vis + wave * .38, 0.0, 1.0));
        #include <colorspace_fragment>
      }
    `,
    transparent:true,depthWrite:false,side:DoubleSide,forceSinglePass:true,
  }));
  shell.renderOrder=guide?2:3;
  group.add(shell);
  return group;
}

export function disposeTree(root) {
  if(!root)return;
  const geometries=new Set(), materials=new Set();
  root.traverse(part=>{
    if(part.isInstancedMesh)part.dispose();
    if(part.geometry)geometries.add(part.geometry);
    if(part.material)materials.add(part.material);
  });
  for(const g of geometries)g.dispose();
  for(const m of materials)m.dispose();
  root.removeFromParent();
}


