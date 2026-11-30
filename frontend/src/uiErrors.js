const statusMessages = {
  400: ['请求内容有误，请检查填写内容', 'Check the values in this request'],
  401: ['未授权，请检查登录状态或 API Key', 'Check your sign-in or API key'],
  402: ['此操作需要有效授权', 'This action requires a valid license'],
  403: ['当前账号权限不足', 'This account does not have permission'],
  404: ['请求的内容不存在', 'The requested record could not be found'],
  409: ['操作和当前状态冲突', 'The current state conflicts with this action'],
  413: ['文件超过本服务的上传上限', 'The file exceeds the upload limit'],
  422: ['请核对输入是否满足本次操作的要求', 'Review the inputs for this action'],
  500: ['服务器内部错误，请稍后再试', 'The server encountered an error. Try again'],
  501: ['服务端缺少该功能所需的依赖，请联系维护者', 'This server is missing a dependency for this feature. Contact the maintainer'],
  502: ['AI 服务返回错误', 'The AI service returned an error'],
  503: ['服务暂时不可用，请稍后再试', 'The service is temporarily unavailable. Try again'],
  504: ['等待服务回执超时，请重试', 'The service took too long to respond. Try again'],
};

const diagnosticPairs = [
  ['所填重复周期与输入时间窗口不符，请提供完整的单周期波形。', 'The specified repetition period does not match the input time window. Supply a waveform covering one full period.'],
  ['请选择有效的工程版本。', 'Choose a valid project revision.'],
  ['当前案例中找不到此工程版本。', 'This project does not contain the selected revision.'],
  ['当前案例中找不到这次计算。', 'This project does not contain the selected calculation.'],
  ['本案例中找不到所选计算。', 'This project does not contain the selected calculation.'],
  ['这个计算未安装。仍可查看已存的结果。', 'This method is unavailable on the server. Saved results are still available.'],
  ['此计算未安装。可以从历史记录查看原结果。', 'This method is unavailable on the server. Saved results are still available.'],
  ['方法版本已更新，请刷新工作台。', 'The method version has changed. Reload the workbench.'],
  ['求解器版本或来源已变更，请刷新能力列表后重新核对输入。', 'The solver version or provider has changed. Refresh available methods and review the inputs.'],
  ['此工程版本没有发布所选物理量。可从此版本的取值目录重新选择。', 'This revision has no output for the selected physical quantity. Choose from this revision’s available outputs.'],
  ['模型接口未接受请求或未能完成响应。 核对服务商状态、接口和模型配置，恢复后继续原任务。', 'The model endpoint rejected the request or did not finish. Check the provider, endpoint and model settings, then resume the task.'],
  ['Base URL 必须是有效的 HTTP(S) 接口地址', 'Enter a valid HTTP(S) base URL'],
  ['请填写模型 ID', 'Enter a model ID'],
  ['请填写所选服务商的 API Key', 'Enter the API key for the selected provider'],
  ['请填写模型 ID 和所选服务商的 API Key；已保存密钥可以留空沿用。', 'Enter the model ID and provider API key. Leave the key field blank to reuse a saved key.'],
  ['API Key 不能包含空白字符，且长度不能超过 8192', 'The API key must contain no whitespace and use at most 8192 characters'],
  ['所选接口不支持这个推理档位，请重新选择。', 'The selected endpoint does not support this reasoning level. Choose another level.'],
  ['无法保存 Agent 配置，请检查数据目录是否可写', 'Could not save Agent settings. Check that the data directory is writable'],
  ['此测试仅用于 Codex exec。', 'This connection test is for Codex exec.'],
  ['请选择 API 服务商；Codex 使用其专用连接测试。', 'Choose an API provider. Codex has its own connection test.'],
  ['Codex 订阅模式不接收 API Key，请使用 CLI 的 ChatGPT 登录。', 'Codex subscription mode uses the ChatGPT sign-in from the CLI. Clear the API key.'],
  ['请从本机 BeamWeft 工作台打开工程文件。', 'Open the project file from a local BeamWeft workbench.'],
  ['请选择 .beamweft 工程文件。', 'Choose a .beamweft project file.'],
  ['文件超过浏览器打开上限，可在桌面版直接打开。', 'The file is too large for browser import. Open it in the desktop app.'],
  ['案例包的记录、编号关联或原件不完整。请从源案例重新导出。', 'The package has incomplete records, references or originals. Export it again from the source project.'],
  ['打开回执缺少有效工作副本地址。请重新检查连接。', 'The server did not return a valid working-copy address. Check the connection and retry.'],
  ['工程正在读取，请稍后保存。', 'Wait for the project to finish loading before saving.'],
  ['工程正在更新，请在完成后发送。', 'Wait for the project update to finish before sending.'],
  ['有任务正在更新工程，请在完成后保存文件。', 'Wait for the project update to finish before saving the file.'],
  ['请先保存当前光路，确认要接入的工程版本。', 'Save the current path and confirm the revision to use.'],
  ['元件不存在', 'The component could not be found'],
  ['需要 reviewer 或 admin 权限', 'Reviewer or administrator permission is required'],
  ['同名批次已存在。请先通过导入预览审阅差异，再确认更新库存。', 'A batch with this name already exists. Review the proposed changes before updating stock.'],
  ['只有已完成的检索结果可以归档。', 'Only completed search results can be archived.'],
  ['所选文献不属于这份检索结果，请重新选择。', 'Select papers from this search result before archiving.'],
  ['校验失败', 'Validation failed'],
  ['网络错误', 'Network error'],
  ['请求失败', 'Request failed'],
  ['请求的内容不存在', 'Not Found'],
  ['未授权', 'Unauthorized'],
  ['权限不足', 'Forbidden'],
  ['服务器内部错误', 'Internal server error'],
  ['此项为必填项', 'Field required'],
  ['此方法不接受这个字段', 'Extra inputs are not permitted'],
  ['输入必须是有效数字', 'Input should be a valid number'],
  ['输入必须是有效整数', 'Input should be a valid integer'],
  ['输入必须是有效文本', 'Input should be a valid string'],
  ['输入必须是有效布尔值', 'Input should be a valid boolean'],
  ['输入必须是有效列表', 'Input should be a valid list'],
  ['输入必须是有效对象', 'Input should be a valid dictionary'],
  ['JSON 无法解析', 'JSON decode error'],
];

const normalized = text => text.trim().replace(/^Value error,\s*/i, '').replace(/[。.!]$/, '').replace(/\s+/g, ' ');
const diagnostics = new Map(diagnosticPairs.flatMap(pair => pair.map(text => [normalized(text), pair])));
const hasChinese = text => /\p{Script=Han}/u.test(text);
const numericBounds = {
  'greater than':'大于', 'greater than or equal to':'大于或等于',
  'less than':'小于', 'less than or equal to':'小于或等于',
};

export function currentLanguage() {
  try { return globalThis.localStorage?.getItem('beamweft-language') === 'en' ? 'en' : 'zh'; }
  catch { return 'zh'; }
}

const select = (pair, lang) => pair[lang === 'en' ? 1 : 0];

function diagnosticMessage(text, lang) {
  if (!text) return '';
  text=String(text);
  // Some method endpoints wrap a Pydantic error in a text response. Keep the
  // reason and field, without displaying an input dump or framework links.
  if (/^\d+ validation errors? for [^\r\n]+\r?\n/.test(text)) {
    const lines = text.split(/\r?\n/);
    const reasons = lines.flatMap((line,index)=>{
      const match = /^\s+(.+?)\s+\[type=[a-z_]+(?:,|\])/i.exec(line);
      if (!match) return [];
      const previous = lines[index-1];
      const field = index > 1 && /^[\w]+(?:\.[\w]+)*$/.test(previous) ? `${previous} · ` : '';
      return [field + diagnosticMessage(match[1],lang)];
    });
    if (reasons.length) return reasons.join('\n');
  }
  if (text.includes(' · ')) {
    const parts=text.split(' · ');
    const tail=parts.pop();
    const pair=diagnostics.get(normalized(tail));
    if (pair) return [...parts,select(pair,lang)].join(' · ');
  }
  const pair = diagnostics.get(normalized(text));
  if (pair) return select(pair, lang);
  const bound = /^Input should be (greater than(?: or equal to)?|less than(?: or equal to)?) (-?[\d.]+(?:e[+-]?\d+)?)$/i.exec(text);
  if (lang === 'zh' && bound) return `输入必须${numericBounds[bound[1].toLowerCase()]} ${bound[2]}`;
  const invalidPosition = /^(位置超出可调范围。|位置需要一个有效数值。)允许的位置为 (.+?) 至 (.+?) mm。按 Esc 可恢复。$/.exec(text);
  if (invalidPosition) {
    const [,reason,min,max]=invalidPosition;
    const en=reason.startsWith('位置超出')?'The position is outside the editable range.':'Enter a valid position.';
    return lang==='en'?`${en} Allowed range: ${min} to ${max} mm. Press Esc to restore.`:text;
  }
  const absentId = /^(元件|借用记录) (\d+) 不存在$/.exec(text);
  if (absentId && lang==='en') return `${absentId[1]==='元件'?'Component':'Loan record'} #${absentId[2]} could not be found.`;
  return text;
}

function withDiagnostic(message, detail, lang) {
  if (!detail || detail === message) return message;
  return `${message} · ${lang==='en' && hasChinese(detail)?'Original diagnostic: ':''}${detail}`;
}

function validationText(issues, lang) {
  return issues?.flatMap(issue => {
    const message = issue?.msg || issue?.message;
    if (typeof message !== 'string') return [];
    const path = Array.isArray(issue.loc) ? issue.loc.filter(key=>key!=='body').join('.') : '';
    const reason = diagnosticMessage(message,lang);
    return [path ? `${path} · ${reason}` : reason];
  }).join('\n');
}

export function errorText(error, lang = currentLanguage()) {
  if (!error) return '';
  if (error.kind === 'network') {
    return lang === 'en' ? `The server did not respond. Check the connection to ${error.origin}.`
      : `未收到服务端回执。请检查与 ${error.origin} 的连接。`;
  }
  if (error.kind === 'http') {
    const {status, detail, requestId, validationIssues}=error;
    const hint=statusMessages[status] ? select(statusMessages[status],lang) : `HTTP ${status}`;
    const text=validationText(validationIssues,lang) || diagnosticMessage(detail,lang);
    const message=status===422 && text && (lang==='zh' || !hasChinese(text)) ? text : withDiagnostic(hint,text,lang);
    return requestId ? `${message} · ${lang==='en'?'Request ID':'请求编号'} ${requestId}` : message;
  }
  const text=typeof error==='string'?error:error.message || String(error);
  const network=/^(?:未收到服务端回执。请检查与 (.+) 的连接。|The server did not respond\. Check the connection to (.+)\.)$/.exec(text);
  if (network) return errorText({kind:'network',origin:network[1] || network[2]},lang);
  const localized=diagnosticMessage(text,lang);
  if (localized !== text) return localized;
  // Compatibility for cached old error strings from the previous client.
  for (const [status, pair] of Object.entries(statusMessages)) {
    const record=pair.find(prefix=>(text.startsWith(prefix+'（') && text.endsWith('）')) || text.startsWith(prefix+' · '));
    if (record) {
      const rest=text.slice(record.length);
      const detail=rest[0]==='（'?rest.slice(1,-1):rest.slice(3).replace(/^Original diagnostic: /,'');
      return errorText({kind:'http',status:Number(status),detail},lang);
    }
    if (pair.includes(text)) return select(pair,lang);
  }
  return text;
}

export function requestError(context) {
  // Store an unmodified diagnostic with the stable HTTP classification so an
  // active error can switch locale without a second request.
  const failure = Object.assign(new Error(),context);
  Object.defineProperty(failure,'message',{get:()=>errorText(context),configurable:true});
  return failure;
}
