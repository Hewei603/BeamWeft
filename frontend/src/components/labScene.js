import {adjustableGap,benchLayout, incidentControl, moveAlongAxis, moveIncidentElement, moveObservationPlane, observationControl, positionControl} from './benchGeometry.js';
import {terminalControl,moveTerminal} from './observationMotion.js';
import {pumpInput} from './beamProbe.js';
import {opticalMedia} from './opticalMedia.js';
import {opticReadings} from './opticPrescription.js';
import {displayProfile, profileInView} from './plotViewport.js';
import {isSourceActive,sourceFromScalars} from './mainBeamSource.js';
import {wavelengthColor} from './BeamLight.js';
import {enteredPosition} from './positionIntent.js';
import {equalValues} from './projectDraft.js';
import {sampleAtZ} from './benchCursorSamples.js';
import {labPath,tableLocks} from './labPath.js';
import {frameScale} from './lab3d/benchFrame.js';

const finite = Number.isFinite;

export function placementZ(text,min,max) {
  if(!finite(min)||!finite(max)||min>max)return null;
  if(text==='')return min+(max-min)/2;
  try{return enteredPosition(text,{min,max});}
  catch{return null;}
}

// A fold inserted on the 3D table needs an explicit angle. In particular,
// never apply the empty-position midpoint or the catalog's normal incidence.
export function foldIncidence(text) {
  if(!text?.trim())return null;
  const angle=placementZ(text,0,85);
  return angle>0&&angle<85?angle:null;
}
const kinds = {mirror:'mirror', lens:'lens', thick_lens:'lens', grin:'lens', aperture:'aperture', grating:'grating', plate:'plate'};

export function launchAt(system) {
  return system.mode === 'single_pass' ? system.source || sourceFromScalars(system) : null;
}

function opticKind(element, medium) {
  if (element.kind !== 'space') return kinds[element.kind] || 'generic';
  const role = String(element.medium_role || '').toLowerCase();
  if (medium.crystal || ['active','cap','absorber'].includes(medium.region) ||
      ['gain','undoped_endcap','endcap','saturable_absorber','absorber','nonlinear'].includes(role) ||
      role.startsWith('nonlinear_')) return 'crystal';
  if (medium.region !== 'air') return 'plate';
  return element.clear_aperture ? 'aperture' : null;
}

// The drawing uses the same axial origin and discontinuities as the 2D T trace.
// No interpolation across a missing material interior or a change at the same z.
export function labSegments(plane, min, max) {
  const profile=plane?.profile;
  if (!profile?.length) return [];
  const splits=new Set(plane.profile_breaks);
  const points=[];
  const breaks=[];
  const omissions=plane.profile_omissions||[];
  let peak=0, gap=false;
  for(let i=0;i<profile.length;i++){
    const point=profile[i];
    if(!finite(point?.[0]) || !finite(point[1]) || point[1]<0){gap=true;continue;}
    const z=point[0],prev=points.at(-1)?.[0];
    if(omissions.some(o=>o.start_mm<z && z<o.end_mm)){gap=true;continue;}
    if(gap || splits.has(i) || z<prev || omissions.some(o=>prev<=o.start_mm && z>=o.end_mm)) breaks.push(points.length);
    points.push(point);
    peak=Math.max(peak,point[1]);
    gap=false;
  }
  return profileInView(points,breaks,{start:min,end:max}).filter(part=>part.length)
    .map(part=>displayProfile(part,peak/1200));
}

// Each continuous piece has an unambiguous value on its own side of a face.
// Pair only common coverage, retaining extrema from both sampling grids.
export function pairedWidths(tParts,sParts) {
  const result=[];
  let i=0,j=0;
  while(i<tParts.length && j<sParts.length){
    const t=tParts[i],s=sParts[j];
    const l=Math.max(t[0][0],s[0][0]),a=t.at(-1)[0],b=s.at(-1)[0],r=Math.min(a,b);
    if(l<r || (l===r && (t.length===1 || s.length===1))){
      const points=[];
      const zs=new Set([l,r]);
      for(const part of [t,s])for(const [z] of part)if(l<z&&z<r)zs.add(z);
      for(const z of [...zs].sort((x,y)=>x-y)){
        points.push([z,sampleAtZ(t,null,z).value,sampleAtZ(s,null,z).value]);
      }
      result.push(points);
    }
    if(a<=b)i++;
    if(b<=a)j++;
  }
  return result;
}

export function guideMagnification(beams,min,max,routes3d,items) {
  let peak=0;
  for(const beam of beams)for(const [,r] of beam.points)peak=Math.max(peak,r);
  return peak>0?Math.max(1,6.6/(peak*frameScale(min,max,routes3d,items))):1;
}

export function benchScene(project, analysis, {pathUid, allPaths=false, additional=[], suppressSource=false, preferences, ui=zh=>zh}={}) {
  const {system}=project;
  const {positions,routes}=benchLayout(project);
  const active=allPaths?routes:[routes.find(r=>r.path.uid===pathUid) || routes.find(r=>r.entrance) || routes[0]].filter(Boolean);
  const pathGeometry=labPath(system.mode,positions,active,preferences,ui);
  const locks=tableLocks(project,routes,pathGeometry.normals,ui);
  const items=[], gaps=[], beams=[], widths=[], channels=[];
  const max=positions.at(-1)?.end ?? 0;
  const min=Math.min(0,...active.map(r=>r.sourceZ??0));
  const cavity=system.mode!=='single_pass';
  function isCompositeSegment(element, medium) {
    if (element.kind !== 'space') return false;
    const role = (element.medium_role || '').toLowerCase();
    return role === 'gain' || role === 'undoped_endcap' || role === 'endcap' || role === 'bonded_endcap' ||
      ['active', 'cap'].includes(medium?.region);
  }
  function addTrain(rows,owner,offset,prefix,path) {
    const media=opticalMedia(owner.system.elements,owner.component_context,owner.parts);
    const assembliesByUid=new Map();
    for (const asm of owner.assemblies || []) {
      if ((asm.path_uid || 'primary') !== path) continue;
      for (const uid of asm.element_uids || []) assembliesByUid.set(uid, asm);
    }
    for (let ri = 0; ri < rows.length; ri++) {
      const {element,index,start,end} = rows[ri];
      const kind=opticKind(element,media[index]);
      if(!kind){
        gaps.push({key:prefix+(element.uid??index),kind:'gap',label:element.name||ui('空气段','Air gap'),
          z:start+offset,end:end+offset,index,pathUid:path,
          terminalKey:path==='primary'&&system.mode==='single_pass'&&index===rows.length-1&&element.uid&&adjustableGap(project,index)?'tail:'+element.uid:null});
        continue;
      }
      // Merge contiguous diffusion-bonded composite crystal segments (e.g. 5YAG + 10Nd:YAG + 5YAG)
      // into ONE single rod + ONE copper heatsink pedestal instead of 3 colliding mounts.
      if (kind === 'crystal' && isCompositeSegment(element, media[index])) {
        const group = [{element, index, start, end, medium: media[index]}];
        const asm0 = element.uid ? assembliesByUid.get(element.uid) : null;
        while (ri + 1 < rows.length) {
          const next = rows[ri + 1];
          const nextKind = opticKind(next.element, media[next.index]);
          const sameAsm = asm0 && next.element.uid && assembliesByUid.get(next.element.uid) === asm0;
          const touching = Math.abs(next.start - group.at(-1).end) <= 1e-6;
          if (nextKind === 'crystal' && touching && (sameAsm || isCompositeSegment(next.element, media[next.index]))) {
            group.push({...next, medium: media[next.index]});
            ri++;
          } else {
            break;
          }
        }
        if (group.length > 1) {
          const first = group[0], last = group.at(-1);
          const totalLen = Math.max(last.end - first.start, 1e-6);
          const gainEntry = group.find(g => (g.element.medium_role || '').toLowerCase() === 'gain') || first;
          const key = prefix + (gainEntry.element.uid ?? gainEntry.index);
          const label = asm0?.name || group.map(g => g.element.name || g.element.uid).join(' + ');
          const segments = group.map(g => ({
            offsetRatio: ((g.start + g.end) / 2 - (first.start + last.end) / 2) / totalLen,
            lengthRatio: (g.end - g.start) / totalLen,
            role: (g.element.medium_role || g.medium?.region || 'cap').toLowerCase(),
          }));
          items.push({
            key, kind: 'crystal', label, z: first.start + offset, end: last.end + offset,
            readout: `${Number(totalLen.toPrecision(4))} mm · ${group.length} ${ui('段键合复合晶体', 'bonded segments')}`,
            normalAngle: pathGeometry.normals.get(key), locked: locks.has(key), lockReason: locks.get(key),
            index: gainEntry.index, pathUid: path, segments,
          });
          continue;
        }
      }
      const key=prefix+(element.uid??index);
      items.push({key,kind,label:element.name || element.uid || kind,z:start+offset,
        readout:opticReadings(element,ui)[0],
        normalAngle:pathGeometry.normals.get(key),locked:locks.has(key),lockReason:locks.get(key),
        end:kind==='aperture'?start+offset:end+offset, index,pathUid:path});
    }
  }
  function addChannel(key,mode,label,wavelength,start,end,axes,launch,uid) {
    const color=wavelengthColor(wavelength);
    const suppressed=suppressSource===true || suppressSource?.has?.(uid);
    const parts=labSegments(axes?.tangential,start,end);
    const other=labSegments(axes?.sagittal,start,end);
    if(launch && !suppressed){
      const radius=launch.tangential?.radius_mm;
      const supply = uid==='primary' ? project.single_pass_power : launch.power_budget;
      const input = supply?.input_w;
      // An inferred or measured reference plane is not a physical emitter.
      const emitter = Number.isFinite(input?.low) && (!input.basis || input.basis==='assumed') &&
        !input.source && input.high == null && supply.wavelength_nm === wavelength;
      items.push({key,kind:'source',z:start,label,pathUid:uid,radius,emitter});
      if(!parts.length && finite(radius) && radius>0){
        parts.push([[start,radius]]);
        const s=(launch.sagittal??launch.tangential)?.radius_mm;
        if(!other.length && finite(s) && s>0)other.push([[start,s]]);
      }
    }
    const status=parts.some(part=>part.length>1)?'profile':parts.length?'spot':'missing';
    const pairs=pairedWidths(parts,other);
    const pump=mode==='incident'&&pumpInput(project,launch);
    const first=items.find(item=>item.pathUid===uid&&item.kind!=='source'&&item.z>start);
    channels.push({key,mode,label,wavelength,color,status,suppressed,paired:pairs.length>0,
      axes,pathUid:uid,start,end,pump,launch:suppressed?null:launch,firstOptic:first?.z});
    pairs.forEach(points=>widths.push({color,points,pathUid:uid}));
    parts.forEach((points,i)=>beams.push({key:key+'/'+i,mode,color,points,pathUid:uid}));
  }
  const hot=analysis?.planes?.tangential?.solution_basis==='hot-cavity-mode';
  const cavityLabel=hot?ui('热腔采样','Hot cavity samples'):ui('冷腔模式','Cold cavity');
  // A downstream section may have a solved field without a local source.
  if(cavity || isSourceActive(system) || suppressSource?.has?.('primary'))addChannel('source',cavity?'cavity':'beam',cavity?cavityLabel:ui('输入面','Input plane'),
    system.wavelength_nm,0,max,analysis?.planes,launchAt(system),'primary');
  addTrain(positions,project,0,'main:','primary');
  for(const route of active){
    if(!finite(route.sourceZ))continue;
    const arm=route.path;
    const trace=analysis?.sections?.paths?.find(p=>p.uid===arm.uid);
    addTrain(route.rows,route.arm,route.sourceZ,'arm:'+arm.uid+':',arm.uid);
    addChannel('arm:'+arm.uid+':source','incident',arm.name||ui('支路输入','Incident input'),arm.wavelength_nm,
      route.sourceZ,route.broken?route.entrance.start:route.endZ,trace?.axes,arm,arm.uid);
  }
  for(const {pathUid:uid,wavelength,axes,label} of additional){
    const primary=uid==='primary';
    const route=primary?null:active.find(r=>r.path.uid===uid);
    if(!primary&&!finite(route?.sourceZ))continue;
    addChannel('field:'+uid+':'+wavelength,primary?'beam':'incident',label||ui('空间采样','Field samples'),wavelength,
      primary?0:route.sourceZ,primary?max:route.broken?route.entrance.start:route.endZ,axes,null,uid);
  }
  for(const plane of project.observation_planes||[]){
    const control=observationControl(plane,positions);
    if(control && control.value>=control.min && control.value<=control.max){
      items.push({key:'probe:'+plane.uid,kind:'probe',label:plane.name||ui('观察面','Observation plane'),z:control.value,uid:plane.uid,pathUid:'primary'});
    }
  }
  const magnification=guideMagnification(beams,min,max,pathGeometry.routes3d,items);
  return {...pathGeometry,min,max,items,gaps,beams,widths,magnification,channels,
    unplaced:active.some(r=>!finite(r.sourceZ)),armCount:routes.length,allPaths};
}

export function labControls(project,geometry) {
  const controls=new Map();
  const add=(key,control,move)=>{
    if (control && finite(control.min) && finite(control.max) && control.max>control.min) {
      controls.set(key,{control,move});
    }
  };
  for(const row of geometry.positions){
    const id=row.element.uid??row.index;
    add('main:'+id,positionControl(project,row.index,geometry.positions),moveAlongAxis);
  }
  for (const route of geometry.routes) {
    for (const row of route.rows) {
      add('arm:'+route.path.uid+':'+(row.element.uid??row.index),incidentControl(route,row.index),moveIncidentElement);
    }
  }
  for(const plane of project.observation_planes||[]){
    add('probe:'+plane.uid,observationControl(plane,geometry.positions),moveObservationPlane);
  }
  const tail=terminalControl(project,geometry.positions);
  if(tail)add('tail:'+tail.gapUid,tail,moveTerminal);
  return controls;
}

export function moveOnTable(project, binding, value, newGapUid) {
  if (!binding || !finite(value)) return project;
  const {control,move}=binding;
  if(value<control.min || value>control.max || value===control.value)return project;
  return move(project,control,value,newGapUid);
}

// Restrict revision comparisons to identifiable physical components. A change
// to a gap can move a lens even when the lens parameters didn't change.
function physicalItems(project) {
  if(!project?.system)return new Map();
  const {positions,routes}=benchLayout(project);
  const items=new Map();
  function collect(rows,owner,pathUid,offset,prefix) {
    const media=opticalMedia(owner.system.elements,owner.component_context,owner.parts);
    for(const {element,index,start} of rows) {
      if(!element.uid || !opticKind(element,media[index]))continue;
      const key=prefix+element.uid;
      items.set(key,{key,element,index,label:element.name||element.uid,pathUid,z:start+offset});
    }
  }
  collect(positions,project,'primary',0,'main:');
  for(const route of routes)if(finite(route.sourceZ))collect(route.rows,route.arm,route.path.uid,route.sourceZ,'arm:'+route.path.uid+':');
  return items;
}

export function revisionOptics(before,after){
  const previous=physicalItems(before),current=physicalItems(after),changes=[];
  for(const [key,item] of current){
    const prior=previous.get(key);
    if(!prior)changes.push({item,type:'added'});
    else if(Math.abs(prior.z-item.z)>1e-9)changes.push({item,prior,type:'moved'});
    else if(!equalValues(prior.element,item.element))changes.push({item,prior,type:'changed'});
  }
  for(const [key,item] of previous)if(!current.has(key))changes.push({item,type:'removed'});
  return changes;
}
