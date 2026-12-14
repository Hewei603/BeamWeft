import React, {useEffect,useState} from 'react';
import {elapsedSeconds} from './taskControl';
import {useUiText} from '../LanguageContext';

export default function TaskProgress({task,event}) {
  const ui=useUiText();
  const [now,setNow]=useState(Date.now);
  useEffect(()=>{const timer=setInterval(()=>setNow(Date.now()),1000);return()=>clearInterval(timer);},[]);
  const elapsed=elapsedSeconds(task.progress?.started_at || task.created_at,now);
  const step=elapsedSeconds(task.progress?.current_step_started_at,now);
  const checkpoint=task.execution_receipt?.checkpoints?.filter(item=>item.decision==='continue').at(-1);
  return <p aria-live="off">{elapsed!=null && <>{ui('已等待','Elapsed')} {Math.floor(elapsed/60)} min {elapsed%60} s · </>}
    {ui('已完成执行步骤','Completed steps')}: {task.progress?.completed_steps ?? 0}{step!=null && <> · {ui('当前步骤','Current step')} {step} s</>}
    {checkpoint?.extension>0 && <small style={{display:'block'}}>{ui(
      `已根据新增计算记录自动续跑，仍是同一个任务（第 ${checkpoint.extension+1} 段）。`,
      `Continuing phase ${checkpoint.extension+1} of the same task using newly saved evidence.`
    )}</small>}
    {event && <output style={{display:'block'}}>{event.message || event.tool || event.name || ({
      round:ui('推理轮次','Agent round'),tool_start:ui('开始计算','Calculating'),tool_complete:ui('计算完成','Step complete'),
      revision:ui('更新画布','Canvas updated'),done:ui('任务完成','Run complete')})[event.type]}</output>}</p>;
}
