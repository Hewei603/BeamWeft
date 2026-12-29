import {equalValues} from './projectDraft.js';

// A move can alter multiple gaps and reference planes. Compare all other
// inputs against the archived graph, including the ordered ports and bindings.
export function layoutEditOnly(base,next) {
  if(!base||!next||base===next||base.nodes.length!==next.nodes.length)return false;
  let changed=false;
  const nodes=next.nodes.map((node,i)=>{
    const old=base.nodes[i];
    if(node.kind!=='layout'||old.kind!=='layout'||old.uid!==node.uid)return node;
    if(!equalValues(node.project,old.project))changed=true;
    return {...node,project:old.project};
  });
  return changed&&equalValues(base,{...next,nodes});
}

// Changes follow the directed optical and calculation links. In particular,
// translating a downstream relay lens cannot switch off its upstream laser.
export function affectedNodes(base,next) {
  const nodes=new Set(next.nodes.filter((node,i)=>!equalValues(node,base.nodes[i])).map(n=>n.uid));
  const edges=[
    ...next.edges.map(e=>[e.from_node,e.to_node]),
    ...(next.physical_links||[]).map(e=>[e.from.node,e.to.node]),
    ...next.nodes.filter(n=>n.section).flatMap(n=>[[n.section,n.uid],[n.uid,n.section]]),
  ];
  for(const uid of nodes)for(const [from,to] of edges)if(from===uid)nodes.add(to);
  return nodes;
}

// Do not cancel a running solver on each pixel. The server can be inside an
// iterative solve after a client disconnects. Keep only one trailing request.
export function createLiveChainQueue(compute,publish,delay=135,rememberReference,dragDelay=650) {
  let desired=null,active=null,timer=null,closed=false,dragging=false;
  function schedule() {
    if(closed||timer!==null||active||!desired)return;
    // Local beams update separately. Let short drags settle before launching
    // the full model, while still sampling sustained motion at bounded cost.
    timer=setTimeout(start,dragging?dragDelay:delay);
  }
  async function start() {
    timer=null;
    if(!desired||closed)return;
    const graph=desired,controller=new AbortController();
    active=controller;
    try {
      const data=await compute(graph,controller.signal);
      if(!closed&&desired&&equalValues(desired,graph)){
        desired=null;
        publish({graph,data});
      }else if(!closed&&desired){
        // During a sustained gesture the display can follow the latest solved
        // position. It must never be published as the current measurement.
        rememberReference?.({graph,data});
      }
    }catch(error){
      if(!closed&&desired&&equalValues(desired,graph)){
        desired=null;
        publish({graph,error:error||new Error('No preview result')});
      }
    }finally{
      active=null;
      schedule();
    }
  }
  return {
    request(graph,moving=false){
      desired=graph;
      if(!graph||moving!==dragging){clearTimeout(timer);timer=null;}
      dragging=moving;
      schedule();
    },
    close(){
      closed=true;
      clearTimeout(timer);
      active?.abort();
    },
  };
}
