export const cascadeLedgerColumns={stage:'级',material:'材料 / 过程',ports:'参与通道（按过程顺序）',input_energy_uj:'总入射 / µJ',target_input_energy_uj:'目标通道入射种子 / µJ',residual_energy_uj:'残余输入模式合计 / µJ',target_output_energy_uj:'目标出射（含种子）/ µJ',net_generated_energy_uj:'目标净生成 / µJ',total_heat_uj:'沉积热 / µJ',mean_deposited_heat_w:'周期平均沉积热 / W',energy_residual_j:'守恒残差 / J'};

export function cascadeLedgerRows(output,inputs={}) {
  if(!Array.isArray(output.stages)||!Array.isArray(output.channels))return [];
  return output.stages.map((stage,index)=>{
    const target=stage.ports?.at(-1),earlier=output.stages.slice(0,index),later=output.stages.slice(index+1);
    let seed=stage.target_input_energy_j ?? null,emitted=stage.target_output_energy_j ?? null;
    const initial=inputs.waveform?.channels;
    if(seed==null && Array.isArray(initial) && !initial.some(c=>c.uid===target) && !earlier.some(s=>s.ports?.includes(target)))seed=0;
    if(emitted==null && !later.some(s=>s.ports?.includes(target)))emitted=output.channels.find(c=>c.uid===target)?.energy_j ?? null;
    // These are identities of the stored, explicitly zero-absorption energy ledger,
    // not an optical propagation or a new integration of the waveform.
    if(stage.absorbed_energy_j===0 && Number.isFinite(stage.net_generated_energy_j)) {
      if(seed==null && emitted!=null)seed=emitted-stage.net_generated_energy_j;
      if(emitted==null && seed!=null)emitted=stage.net_generated_energy_j+seed;
    }
    const micro=value=>Number.isFinite(value)?value*1e6:null;
    return {stage:stage.stage,material:stage.material+' · '+stage.process,ports:(stage.ports || []).join(' → '),
      input_energy_uj:micro(stage.input_energy_j),target_input_energy_uj:micro(seed),
      residual_energy_uj:emitted==null?null:micro(stage.output_energy_j-emitted),target_output_energy_uj:micro(emitted),
      net_generated_energy_uj:micro(stage.net_generated_energy_j),total_heat_uj:micro(stage.total_heat_j),
      mean_deposited_heat_w:stage.mean_deposited_heat_w,energy_residual_j:stage.energy_residual_j};
  });
}
