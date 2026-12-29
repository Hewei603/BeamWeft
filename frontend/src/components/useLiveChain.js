import {useEffect,useMemo,useRef,useState} from 'react';
import {chainsApi} from '../api/chains';
import {equalValues} from './projectDraft';
import {createLiveChainQueue,layoutEditOnly} from './liveChain';

export function useLiveChain(caseId,baseId,runId,baseline,graph,enabled,moving) {
  const scope=useMemo(()=>({caseId,baseId,runId,baseline}),[caseId,baseId,runId,baseline]);
  const [results,setResults]=useState([]);
  const queue=useRef(null);
  const eligible=useMemo(()=>Boolean(enabled&&baseId&&runId&&layoutEditOnly(baseline,graph)),
    [enabled,baseId,runId,baseline,graph]);
  const match=eligible&&results.find(r=>r.scope===scope&&equalValues(r.graph,graph));
  const pending=eligible&&!match;
  useEffect(()=>{
    if(!scope.runId)return;
    const remember=item=>setResults(previous=>[
      {...item,scope},...previous.filter(row=>row.scope===scope&&row.data).slice(0,2),
    ]);
    const work=createLiveChainQueue(async (next,signal)=>{
      const reply=await chainsApi.preview(scope.caseId,scope.baseId,next,signal);
      if(!reply?.preview||reply.base_id!==scope.baseId||!Array.isArray(reply.nodes))
        throw new Error('整机预览与当前版本不匹配。');
      return reply;
    },remember,135,item=>{
      if(item.data.status==='completed'&&item.data.spatial?.segments?.length)remember(item);
    });
    queue.current=work;
    return ()=>{work.close();queue.current=null;};
  },[scope]);
  useEffect(()=>{queue.current?.request(pending?graph:null,moving);},[scope,graph,pending,moving]);
  return {
    pending,data:match?.data,error:match?.error,
    retry:()=>setResults(previous=>previous.filter(row=>row!==match)),
    reference:pending?results.find(r=>r.scope===scope&&r.data):null,
  };
}
