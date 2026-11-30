import React from 'react';
import {useUiText} from '../LanguageContext';
import {studySpecText} from './studyTerms';

export default function SourceConditions({source,target}) {
  const ui=useUiText();
  const conditions=Object.entries(source?.condition_values || {}).flatMap(([key,value])=>{
    const label=target.conditions?.[key]?.label || source.conditions?.[key]?.label;
    return label?[studySpecText(ui,label)+' · '+value]:[];
  });
  return conditions.length ? <small>{ui('来源工况','Source conditions')} · {conditions.join(ui('，',', '))}</small>:null;
}
