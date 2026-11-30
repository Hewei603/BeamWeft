import {useEffect,useMemo,useState} from 'react';
import {workbenchApi} from '../api/workbench';
import {powerWaveform} from './studyScientificView';
import {sourceKey} from './studyConnections';
export function useStudyWaveform(caseId,definition,connections,manual,offeredState) {
  const field=Object.entries(definition.input_ports || {}).find(([,p])=>p.quantity==='laser.power-waveform')?.[0];
  const ref=field && connections[field];
  const raw=ref?(offeredState?.reference && sourceKey(offeredState.reference)===sourceKey(ref)?offeredState.value:null):manual[field];
  const inline=useMemo(()=>{try{return powerWaveform(typeof raw==='string'?JSON.parse(raw):raw);}catch{return null;}},[raw]);
  const key=ref?.run_id && !inline?JSON.stringify([caseId,ref.run_id,ref.port]):null;
  const [result,setResult]=useState(null),[attempt,retry]=useState(0);
  useEffect(()=>{
    if(!key)return;
    const [id,run,port]=JSON.parse(key),controller=new AbortController();
    workbenchApi.studyOutput(id,run,port,controller.signal).then(record=>{if(!controller.signal.aborted)setResult({key,waveform:powerWaveform(record.value)});})
      .catch(error=>{if(!controller.signal.aborted)setResult({key,error});});
    return ()=>controller.abort();
  },[key,attempt]);
  return {waveform:inline || (result?.key===key?result.waveform:null),error:result?.key===key?result.error:null,retry:()=>retry(n=>n+1)};
}
