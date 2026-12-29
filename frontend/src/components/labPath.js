import {station,routeLeg} from './lab3d/benchFrame.js';
import {adjustableGap} from './benchGeometry.js';
import {mirrorAction} from './sharedInteractions.js';

const rad=Math.PI/180;
const mirrorKey=(row,prefix)=>prefix+(row.element.uid??row.index);

// AOI is measured from the surface normal. It sets the included arm angle
// but cannot choose the left/right handedness of a planar installation.
function bends(rows,offset,prefix,preferences) {
  const start=rows[0]?.start, end=rows.at(-1)?.end;
  return rows.filter(r=>r.element.kind==='mirror' && start<r.start && r.start<end)
    .map((row,i)=>{
      const key=mirrorKey(row,prefix);
      const side=preferences[key];
      const sign=side===1||side===-1?side:(i%2?-1:1);
      return {key,label:row.element.name||key,z:row.start+offset,aoi:row.element.aoi_deg,sign};
    });
}

function legs(start,end,turns,heading,normals) {
  const result=[];
  let anchor={start,x:0,y:0,angle:heading};
  for(const turn of turns) {
    result.push({...anchor,end:turn.z});
    normals.set(turn.key,anchor.angle-turn.sign*turn.aoi*rad);
    const angle=anchor.angle+turn.sign*(Math.PI-2*turn.aoi*rad);
    anchor={start:turn.z,...station(anchor,turn.z),angle};
  }
  result.push({...anchor,end});
  return result;
}

function needsUnfolding(mode,main,arm,route,invalid,ui) {
  if(mode==='ring')return ui('环腔按一周展开，未验证空间闭合。','Ring shown as one unfolded pass. Spatial closure unverified.');
  if(invalid)return invalid.label+ui(' 需设置非零入射角才能折叠，当前沿轴展开。',' needs a nonzero incidence angle. Showing the unfolded path.');
  for(const path of [main,arm]){
    if(path.some((t,i)=>i>0 && path[i-1].z===t.z))
      return ui('折镜位置重合，请调整镜间距离。','Separate coincident folding mirrors to enable folding.');
  }
  // A transmitted branch can join the outgoing axis through the first
  // mirror. A later transmission would leave that common path.
  for(const row of route?.shared||[]){
    if(row.element.kind!=='mirror'||!main.some(t=>t.key===mirrorKey(row,'main:')))continue;
    const action=mirrorAction(route.path,row.element.uid);
    if(['reflect','legacy_reflect'].includes(action))continue;
    if(row===route.entrance&&action==='transmit_thin')continue;
    return action==='transmit_thin'
      ?ui('支路在共用折镜处方向不一致，按轴展开。','Branch direction differs at a shared mirror. Showing unfolded geometry.')
      :ui('请先为支路选择共用折镜的透射或反射，当前沿轴展开。','Select transmission or reflection for the shared mirror. Showing unfolded geometry.');
  }
  return '';
}

// The branch z origin is registered to the main axis. Build its private path
// ending at the join, then reuse the same physical legs in their shared range.
function incidentLegs(primary,route,arm,normals) {
  const z=route.entrance.start,end=route.broken?z:route.endZ;
  const entry=routeLeg(primary,z);
  const target=station(entry,z);
  const reflected=mirrorAction(route.path,route.entrance.element.uid);
  const before=primary.find(l=>l.end===z);
  const tangent=before && ['reflect','legacy_reflect'].includes(reflected)?before.angle:entry.angle;
  const heading=arm.reduce((a,t)=>a-t.sign*(Math.PI-2*t.aoi*rad),tangent);
  const rows=legs(route.sourceZ,z,arm,heading,normals);
  const stop=station(rows.at(-1),z);
  for (const l of rows){
    l.x+=target.x-stop.x;
    l.y+=target.y-stop.y;
  }
  for(const part of primary){
    const start=Math.max(z,part.start),last=Math.min(end,part.end);
    if(start<last)rows.push({...part,...station(part,start),start,end:last});
  }
  return rows;
}

export function labPath(mode,positions,route,preferences={},ui=zh=>zh) {
  const armPlaced=Number.isFinite(route?.sourceZ);
  const main=bends(positions,0,'main:',preferences);
  const arm=armPlaced?bends(route.rows,route.sourceZ,'arm:'+route.path.uid+':',preferences):[];
  const turns=[...main,...arm];
  const invalid=mode==='ring'?null:turns.find(t=>!Number.isFinite(t.aoi)||t.aoi<=0||t.aoi>=90);
  const foldIssue=needsUnfolding(mode,main,arm,route,invalid,ui);
  const folded=!!(turns.length&&!foldIssue&&!preferences.unfolded);
  const normals=new Map();
  const primary=legs(0,positions.at(-1)?.end??0,folded?main:[],0,normals);
  const routes3d={primary};
  const paths=armPlaced?{...routes3d,[route.path.uid]:incidentLegs(primary,route,folded?arm:[],normals)}:routes3d;
  return {routes3d:paths,turns,normals,folded,foldIssue,invalidFold:invalid?.key};
}

// Direct dragging is for isolated motion. More complex changes remain
// available from explicit parameter edits and in the unfolded view.
export function tableLocks(project,routes,normals,ui=zh=>zh) {
  const locks=new Map();
  for(const group of project.assemblies||[]){
    if(group.element_uids?.length>1)for(const uid of group.element_uids){
      const prefix=group.path_uid && group.path_uid!=='primary'?'arm:'+group.path_uid+':':'main:';
      locks.set(prefix+uid,ui('组合件，请在属性中整组移动','Mounted group. Move together in Properties.'));
    }
  }
  const elements=project.system.elements;
  for(const route of routes){
    if(!route.entrance)continue;
    const entry=route.entrance;
    const host=adjustableGap(project,entry.index)?entry.index-1:entry.index;
    for(const index of new Set([entry.index,host])){
      const el=elements[index];
      if(el)locks.set('main:'+(el.uid??index),ui('关联支路入口，请在属性中调整','Branch anchor. Edit in Properties.'));
    }
  }
  for(const plane of project.observation_planes||[]){
    if(plane.position_reference!=='fixed_z' && plane.target_uid)
      locks.set('main:'+plane.target_uid,ui('绑定观察面，请在属性中调整','Attached probe. Edit in Properties.'));
  }
  for(const key of normals.keys())locks.set(key,ui('折镜连接两臂，请调臂长或切到展开','Shared vertex. Edit arm length or unfold.'));
  return locks;
}

export function withTableBounds(item,bounds,scene) {
  if(item.locked||!Number.isFinite(bounds?.min)||!Number.isFinite(bounds.max))return item;
  let {min,max}=bounds;
  if(scene.folded && item.kind==='probe'){
    const path=scene.routes3d.primary;
    const leg=routeLeg(path,item.z);
    min=Math.max(min,leg.start);
    max=Math.min(max,leg.end);
  }
  if(scene.folded && item.pathUid==='primary' && item.z===scene.max){
    // A zero-length last leg would silently turn the preceding fold into
    // an end mirror. Keep the vertex distinct to floating-point precision.
    const legs=scene.routes3d.primary;
    const vertex=legs.at(-1).start;
    if(legs.length>1)min=Math.max(min,vertex+Number.EPSILON*Math.max(1,Math.abs(vertex)));
  }
  return min<max?{...item,min,max}:item;
}
