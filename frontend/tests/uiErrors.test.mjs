import assert from 'node:assert/strict';
import {test} from 'node:test';
import {errorText, requestError} from '../src/uiErrors.js';

test('an existing failure switches languages without requesting or losing the original data', () => {
  const detail='所填重复周期与输入时间窗口不符，请提供完整的单周期波形。';
  const failure=requestError({kind:'http',status:422,detail});
  assert.equal(errorText(failure,'zh'),detail);
  assert.match(errorText(failure,'en'),/repetition period.*one full period/);
  assert.equal(failure.status,422);
  assert.equal(failure.detail,detail);
});

test('network, common validation and legacy cached failures retain the next action in both languages', () => {
  const failed=requestError({kind:'network',origin:'http://localhost:8885'});
  assert.match(errorText(failed,'zh'),/检查.*localhost/);
  assert.match(errorText(failed,'en'),/Check the connection to http:\/\/localhost:8885/);
  assert.equal(errorText('请求的内容不存在（当前案例中找不到此工程版本。）','en'),
    'The requested record could not be found · This project does not contain the selected revision.');
  assert.match(errorText(requestError({kind:'http',status:422,detail:'model · Field required'}),'zh'),/model · 此项为必填项/);
});

test('arbitrary server diagnostics and request IDs survive localization', () => {
  const failure=requestError({kind:'http',status:500,detail:'扩展原始诊断 m=3',requestId:'abc123'});
  assert.match(errorText(failure,'en'),/Original diagnostic: 扩展原始诊断 m=3 · Request ID abc123/);
  assert.match(errorText(failure,'zh'),/服务器内部错误.*扩展原始诊断 m=3 · 请求编号 abc123/);
});

test('a validation receipt exposes each field reason and omits echoed form contents', () => {
  const detail = '2 validation errors for ResolvedCrystalPulse\nfull_period_ns\n'
    + '  Value error, 所填重复周期与输入时间窗口不符，请提供完整的单周期波形。 [type=value_error, input_value={private input}]\n'
    + 'ports.0\n  Field required [type=missing, input_value={}]\n'
    + 'For further information visit https://errors.pydantic.dev/2.13/v/missing';
  const failure = requestError({kind:'http',status:422,detail});
  assert.equal(errorText(failure,'en'), 'full_period_ns · The specified repetition period does not match the input time window. Supply a waveform covering one full period.\nports.0 · Field required');
  assert.match(errorText(failure,'zh'), /^full_period_ns · 所填重复周期与输入时间窗口不符.*\nports\.0 · 此项为必填项$/);
  assert.equal(failure.detail, detail);
});

test('structured validation renders all fields in the selected language', () => {
  const failure = requestError({kind:'http', status:422, detail:'Invalid inputs', validationIssues:[
    {loc:['body','crystal','extra'], msg:'Extra inputs are not permitted'},
    {loc:['body','ports',0], msg:'Input should be a valid string'},
    {loc:['body','pump_w'], msg:'Input should be greater than or equal to 0'},
  ]});
  assert.equal(errorText(failure,'zh'), 'crystal.extra · 此方法不接受这个字段\nports.0 · 输入必须是有效文本\npump_w · 输入必须大于或等于 0');
  assert.equal(errorText(failure,'en'), 'crystal.extra · Extra inputs are not permitted\nports.0 · Input should be a valid string\npump_w · Input should be greater than or equal to 0');
});
