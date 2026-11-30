export function readStudyLink(search) {
  if(!search.has('study'))return {requested:false,id:null,error:''};
  const values=search.getAll('study'),text=values[0] || '';
  const id=/^[1-9]\d*$/.test(text)?Number(text):NaN;
  return values.length===1 && Number.isSafeInteger(id)
    ? {requested:true,id,error:''}
    : {requested:true,id:null,error:'计算记录链接无效：study 需要一个正整数编号。'};
}

export function studyRecordPath(caseId,runId) {
  if(![caseId,runId].every(value=>Number.isSafeInteger(Number(value)) && Number(value)>0))return null;
  return '/cases/'+Number(caseId)+'?study='+Number(runId);
}
