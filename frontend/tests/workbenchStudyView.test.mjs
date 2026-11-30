import {strict as assert} from 'node:assert';
import test from 'node:test';
import {studyViewForCall} from '../src/components/workbenchStudyView.js';

test('archive IDs and adjustment settings survive navigation from the evidence list', () => {
  const view={tool_call_id:77,run_id:31,comparison_id:40,selection:{mode:'adjustment',roles:['hidden','control']}};
  assert.equal(studyViewForCall({id:77, output:{workbench_view:view}}),view);
  const old={baseline_id:31,search_id:40,roles:['hidden','control']};
  assert.deepEqual(studyViewForCall({id:77,name:'inspect_adjustment_policy',output:old}),{
    run_id:31,comparison_id:40,selection:view.selection,label:'查看比较 #40 的调节策略',
  });
});

test('historic scientific receipts link to the saved study, while ordinary tool IDs remain tool IDs', () => {
  const call={id:77,output:{study_record:{id:31,title:'测试传播'}}};
  assert.equal(studyViewForCall(call).run_id,31);
  assert.equal(studyViewForCall({id:31,output:{id:42,revision_id:4}}),null);
  assert.equal(studyViewForCall(undefined),null);
});
