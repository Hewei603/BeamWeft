import {equalValues} from './projectDraft.js';
import {revisionOptics} from './labScene.js';

// A bounded summary for the viewer. Model arguments, solver arrays and messages
// stay out of this feed. Only the backend identifies an operation's target.
export function canvasTag(tag) {
  if (!Number.isSafeInteger(tag?.at_ms)) return null;
  const {kind, action, version, parent, run, at_ms:at}=tag;
  const id=value=>Number.isSafeInteger(value)&&value>0?value:null;
  return {at, kind, action, version:id(version), parent:id(parent), run:id(run)};
}

export function inletEvents(tasks,stream,external,expired) {
  const events=[];
  if (tasks?.id===stream?.runId && tasks) {
    const active=tasks.active || ['pending','running'].includes(tasks.status);
    for(const row of stream.entries||[]) {
      const tag=row.canvas;
      const running=row.status==='running';
      if (!tag || (running&&(!active || tasks.stop_pending || tasks.execution_owner_state==='unverified')))continue;
      const step=tasks.steps?.find(s=>s.tool_call_id===row.call);
      if(running && step?.tool_status && step.tool_status!=='running')continue;
      events.push({...tag,id:'w'+tasks.id+'-'+row.call,source:'Weft Agent',status:row.status,running,
        tool:row.tool,title:step?.label});
    }
  }
  for (const row of external||[]) {
    const tag=canvasTag(row.canvas);
    if(!tag)continue;
    events.push({...tag,id:'m'+row.operation_id,source:'MCP',tool:row.name,title:row.title,
      running:row.status==='running'&&!row.stopping,
      status:row.stopping?'stopping':row.status==='completed'&&row.outcome?row.outcome:row.status});
  }
  // Running events remain authoritative. Finished events are short-lived,
  // including after a reconnect. Sort the merged sources by server time.
  return events.filter(e=>e.running||e.at+5600>expired).sort((a,b)=>b.at-a.at);
}

export function matchingAction(events,kind,version,dirty,run) {
  if (dirty || !Number.isSafeInteger(version) || version<=0)return {};
  const matching=events.filter(e=>e.kind===kind &&
    (e.action==='edit'&&e.running ? e.parent : e.version)===version);
  const edit=matching.find(e=>e.action==='edit'&&!e.running&&['ok','completed'].includes(e.status));
  const solve=matching.find(e=>e.action==='solve');
  // A solve can finish before a reload, or after the next run. Never celebrate
  // another revision's output, or a partial run, as this canvas's new result.
  const landed=solve&&!solve.running&&['completed','ok'].includes(solve.status)&&
    (kind==='project'||(solve.run&&solve.run===run?.id&&run.chain_id===version&&run.status==='completed'));
  return {edit,solving:solve?.running?solve:null,landed:landed?solve:null};
}

const parameters={
  focal_mm:'f',length_mm:'L',radius_mm:'R',aoi_deg:'i',front_radius_mm:'R₁',
  back_radius_mm:'R₂',thickness_mm:'d',wavelength_nm:'λ',power_w:'P',z_mm:'z',n:'n',
};
const units={mm:'mm',nm:'nm',deg:'°',w:'W'};
function delta(before,after) {
  if(!before)return '';
  for(const [key,label] of Object.entries(parameters)){
    const a=before[key],b=after[key];
    if(a!==b&&Number.isFinite(a)&&Number.isFinite(b)){
      const unit=units[key.split('_').at(-1)]||'';
      return label+' '+a+' → '+b+(unit?' '+unit:'');
    }
  }
  return '';
}

// Compare immutable optical inputs only, after both the save and the local
// version switch. Identical IDs on other branches are deliberately distinct.
export function opticalDelta(kind,previous,current) {
  if(!current)return [];
  const layouts=snapshot=>kind==='project'?[{project:snapshot}]:
    (snapshot?.nodes||[]).filter(n=>n.kind==='layout'&&n.project);
  const old=new Map(layouts(previous).map(n=>[n.uid,n.project]));
  const changed=[];
  for(const node of layouts(current)){
    const project=node.project,prior=old.get(node.uid);
    for(const {item,type,prior:before} of revisionOptics(prior,project)){
      if(type==='removed')continue;
      const pos=z=>Number(z.toPrecision(7));
      const change=type==='moved'?'z '+pos(before.z)+' → '+pos(item.z)+' mm':delta(before?.element,item.element);
      changed.push({node:node.uid,path:item.pathUid,uid:item.element.uid,kind:'element',label:item.label,
        delta:change,added:!before,rank:before?0:1});
    }
    function source(path,now,before) {
      if(now&&before&&now.wavelength_nm!==before.wavelength_nm)changed.push({
        node:node.uid,path,uid:path,kind:'source',label:now.name||path,delta:delta(before,now),rank:1});
    }
    source('primary',project.system,prior?.system);
    for(const arm of project.incident_paths||[])source(arm.uid,arm,prior?.incident_paths?.find(a=>a.uid===arm.uid));
    for(const p of project.observation_planes||[]){
      const prev=prior?.observation_planes?.find(item=>item.uid===p.uid);
      if(!equalValues(prev,p))changed.push({node:node.uid,path:'primary',uid:p.uid,kind:'plane',
        label:p.name||p.uid,delta:delta(prev,p),added:!prev,rank:1});
    }
  }
  return changed.sort((a,b)=>a.rank-b.rank);
}
