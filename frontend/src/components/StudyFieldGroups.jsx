import React from 'react';
import {useUiText} from '../LanguageContext';
import {scientificFieldGroups} from './studyScientificView';
export default function StudyFieldGroups({properties,values,method,render}) {
  const ui=useUiText(),groups=scientificFieldGroups(properties,values,method);
  return <>{groups.primary.map(render)}
    {groups.numerical.length>0 && <details className="study-advanced-fields"><summary>{ui('数值精度与网格设置','Numerical precision and grid')} · {groups.numerical.length}</summary><small>{ui('保留方法默认值；展开后可修改，最终采用值记录在冻结参数表。','Method defaults are retained. Changes are recorded in frozen inputs.')}</small>{groups.numerical.map(render)}</details>}
    {groups.modeOptional?.length>0 && <details className="study-advanced-fields"><summary>{ui('混频 / 走离专用参数（当前 GNLSE 模式未使用）','Mixing / walk-off fields (unused in GNLSE mode)')} · {groups.modeOptional.length}</summary>{groups.modeOptional.map(render)}</details>}
    {groups.inactive.length>0 && <details className="study-inactive-fields"><summary>{ui('CW 不使用的 Q 开关设置','Q-switch fields unused in CW')} · {groups.inactive.length}</summary><p>{ui('当前 CW 分支不读取这些量。为切回调 Q 保留原值；这里不可编辑。','CW does not consume these values. They are retained for switching back to Q switching and are read-only here.')}</p><fieldset disabled>{groups.inactive.map(render)}</fieldset></details>}
  </>;
}
