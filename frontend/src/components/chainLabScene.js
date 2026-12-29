import {benchScene,guideMagnification} from './labScene.js';
import {scopedKey} from './chainLab.js';
import {routeLeg,station} from './lab3d/benchFrame.js';

function channelLegend(channels) {
  const byMode=new Map();
  for(const channel of channels) {
    const id=Number.isFinite(channel.wavelength)
      ?JSON.stringify([channel.wavelength,channel.status,channel.paired]):channel.key;
    if(!byMode.has(id))byMode.set(id,{...channel,labels:[],cavity:new Set()});
    const row=byMode.get(id);
    row.labels.push(channel.label);
    if(channel.mode==='cavity')row.cavity.add(channel.modeLabel);
  }
  return [...byMode.values()].map(({labels,cavity,...channel})=>({
    ...channel,label:labels.join('\n'),mode:cavity.size?'cavity':channel.mode,modeLabel:[...cavity].join(' / '),
  }));
}

function sharedStations(items,routes) {
  const locations=new Map();
  for(const item of items) {
    if(item.kind==='probe'||item.kind==='source')continue;
    const z=(item.z+item.end)/2;
    const {x,y}=station(routeLeg(routes[item.pathUid],z),z);
    const id=[z,x,y].map(value=>Math.round(value*1e8)).join(',');
    if(!locations.has(id))locations.set(id,{z,labels:[]});
    locations.get(id).labels.push(item.label);
  }
  return [...locations.values()].filter(row=>row.labels.length>1);
}

// Disconnected paths share a physical scale but no registered spacing. Keep each
// lane fixed while dragging so that rebuilding a draft does not move its peers.
function spaceLanes(lanes,previous) {
  if(lanes.size<2)return;
  let span=0;
  for(const lane of lanes.values()) {
    let left=Infinity,right=-Infinity;
    lane.low=Infinity;
    lane.high=-Infinity;
    for(const leg of lane.legs) {
      const end=station(leg,leg.end);
      left=Math.min(left,leg.x,end.x);
      right=Math.max(right,leg.x,end.x);
      lane.low=Math.min(lane.low,leg.y,end.y);
      lane.high=Math.max(lane.high,leg.y,end.y);
    }
    span=Math.max(span,right-left,lane.high-lane.low);
  }
  const gap=Math.max(1,span*.2),offsets=new Map();
  let y=0;
  for(const [key,{legs,low,high}] of lanes) {
    const dy=previous?.get(key)??y-low;
    offsets.set(key,dy);
    for(const leg of legs)leg.y+=dy;
    y+=high-low+gap;
  }
  return offsets;
}

function registerRoutes(section,scene,offset,lanes,routes) {
  function lane(key) {
    if(!lanes.has(key))lanes.set(key,{legs:[]});
    return lanes.get(key);
  }
  const main=lane(section.registered?section.lane:section.uid);
  const last=main.last,connected=last&&Math.abs(last.end-offset)<1e-8;
  const origin=connected?station(last,last.end):{x:offset,y:0};
  const heading=connected?last.angle:0,cos=Math.cos(heading),sin=Math.sin(heading);
  for(const [uid,legs] of Object.entries(scene.routes3d)) {
    const route=section.routes.find(entry=>entry.path.uid===uid);
    const branch=route?.display_lane_hint==='branch'&&!route.broken&&!scene.folded&&route.entrance.start>route.sourceZ;
    const key=scopedKey(section.uid,uid);
    routes[key]=legs.map(leg=>{
      const placed={start:leg.start+offset,end:leg.end+offset,angle:leg.angle+heading,
        x:origin.x+cos*leg.x-sin*leg.y,y:origin.y+sin*leg.x+cos*leg.y};
      (branch&&leg.end+section.offset_mm<=route.entrance.start?lane(key):main).legs.push(placed);
      return placed;
    });
  }
  main.last=routes[scopedKey(section.uid,'primary')].at(-1);
  return heading;
}

export function chainLabScene(profiles,preferences={},ui=zh=>zh,previousOffsets) {
  const routes3d={},normals=new Map(),lanes=new Map();
  const items=[],gaps=[],turns=[],beams=[],widths=[],channels=[];
  let min=0,max=0,folded=false,unplaced=false,foldIssue='',invalidFold;
  const ordered=[...profiles].sort((a,b)=>a.section.offset_mm-b.section.offset_mm);
  for(const {section,analysis,suppressSource,additional} of ordered) {
    const {uid,project}=section,prefix=scopedKey(uid,''),prefs={unfolded:preferences.unfolded};
    for(const [key,value] of Object.entries(preferences))if(key.startsWith(prefix))prefs[key.slice(prefix.length)]=value;
    const scene=benchScene(project,analysis,{allPaths:true,preferences:prefs,suppressSource,additional,ui});
    const offset=section.registered?section.offset_mm:0;
    const heading=registerRoutes(section,scene,offset,lanes,routes3d);
    const primaryPath=prefix+'primary';
    const scoped=row=>({...row,key:prefix+row.key,label:(section.label||uid)+' · '+row.label});
    const placed=row=>({...scoped(row),z:row.z+offset,end:row.end==null?row.end:row.end+offset,
      normalAngle:row.normalAngle==null?undefined:row.normalAngle+heading,pathUid:prefix+row.pathUid,primaryPath});
    const trace=row=>({...row,key:row.key&&prefix+row.key,pathUid:prefix+row.pathUid,
      points:offset?row.points.map(([z,...rest])=>[z+offset,...rest]):row.points});
    min=Math.min(min,scene.min+offset);
    max=Math.max(max,scene.max+offset);
    unplaced||=scene.unplaced;
    folded||=scene.folded;
    if(scene.foldIssue) {
      if(!foldIssue) {
        foldIssue=(section.label||uid)+' · '+scene.foldIssue;
        invalidFold=scene.invalidFold&&prefix+scene.invalidFold;
      }
    }else for(const turn of scene.turns)turns.push({...scoped(turn),z:turn.z+offset});
    for(const [key,angle] of scene.normals)normals.set(prefix+key,angle+heading);
    for(const item of scene.items)items.push(placed(item));
    for(const gap of scene.gaps)gaps.push({...placed(gap),terminalKey:gap.terminalKey&&prefix+gap.terminalKey});
    for(const channel of scene.channels)channels.push({...scoped(channel),modeLabel:channel.label,offset,
      pathUid:prefix+channel.pathUid,start:channel.start+offset,end:channel.end+offset,
      firstOptic:channel.firstOptic!=null?channel.firstOptic+offset:undefined});
    for(const beam of scene.beams)beams.push(trace(beam));
    for(const width of scene.widths)widths.push(trace(width));
  }
  const laneOffsets=spaceLanes(lanes,previousOffsets);
  const magnification=guideMagnification(beams,min,max,routes3d,items);
  return {routes3d,normals,items,gaps,turns,beams,widths,channels,min,max,magnification,
    legend:channelLegend(channels),sharedStations:sharedStations(items,routes3d),folded,foldIssue,invalidFold,
    unplaced,laneOffsets,separated:lanes.size>1,allPaths:true};
}
