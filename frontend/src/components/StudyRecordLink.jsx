import React from 'react';
import {useUiText} from '../LanguageContext';

export default function StudyRecordLink({view,onOpenStudy,title,className}) {
  const ui=useUiText();
  if (!view?.run_id || !onOpenStudy) return null;
  const destination=(view.comparison_id?ui('比较 #','Comparison #'):ui('计算 #','Calculation #'))+(view.comparison_id || view.run_id);
  const label=title ? title+' · '+destination : ui(view.label || '查看'+destination,'View '+destination);
  return <button type="button" className={className}
    onClick={()=>onOpenStudy(view.run_id,null,view.comparison_id ?? null,null,view.selection ?? null)}>{label}</button>;
}
