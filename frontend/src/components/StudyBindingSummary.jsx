import React from 'react';
import {inputBindingSummary} from './studyBindings';
import {useUiText} from '../LanguageContext';
import {englishInputTitle} from './studyEnglishLabels';

export default function StudyBindingSummary({definition,connections,revision}) {
  const ui=useUiText();
  const state=inputBindingSummary(definition,connections,revision,ui);
  return <section className="study-binding-summary" aria-label={ui('本次计算依据','Input basis for this calculation')}>
    <strong>{state.independent?ui('本次为独立参数试算','Independent parameter trial'):state.entries.some(entry=>entry.layout)?ui('本次已绑定工程光路输入','Project optical layout is bound'):ui('本次仅引用以下物理量','Only the quantities below are bound')}</strong>
    {state.entries.length>0 && <ul>{state.entries.map(entry=><li key={entry.key}>{ui(entry.label,englishInputTitle(entry.key,entry.label))} ← {entry.source}</li>)}</ul>}
    <p>{state.independent?ui('未绑定工程参数；计算将采用表单填写值及方法默认值。','No project parameters are bound. The calculation uses form values and method defaults.'):ui('其余参数采用表单填写值及方法默认值；引用单个物理量不会自动带入其他工程参数。','Other inputs use form values and method defaults. Binding one quantity does not import other project parameters.')}
      {state.catalogOnly && ui(' 工程 #'+revision+' 目前仅用于浏览候选来源，尚未被本次计算引用。',' Revision #'+revision+' is only being browsed; it is not bound to this calculation.')}</p>
  </section>;
}
