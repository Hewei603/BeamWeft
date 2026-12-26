export function projectFileUrl(value) {
  const url=new URL(value);
  if(url.protocol!=='http:' || !['localhost','127.0.0.1','[::1]'].includes(url.hostname) ||
      url.username || url.password || url.hash || !/^\/cases\/[1-9]\d*$/.test(url.pathname) ||
      [...url.searchParams].some(([key,value])=>key!=='model_revision' || !/^[1-9]\d*$/.test(value))) {
    throw Error('打开回执缺少有效工作副本地址。请重新检查连接。');
  }
  return url.href;
}

export function shouldUseNativeDocumentPicker(pickerStatus, env = {}) {
  if (!pickerStatus?.available || pickerStatus?.native_shell === false) return false;
  const webdriver = env.webdriver ?? Boolean(globalThis.navigator?.webdriver);
  if (webdriver) return false;
  const hasWebView = env.hasWebView ?? Boolean(globalThis.window?.chrome?.webview);
  if (pickerStatus?.native_shell === true || hasWebView) return true;
  const pageOrigin = env.pageOrigin ?? globalThis.window?.location?.origin;
  const apiOrigin = env.apiOrigin;
  if (pageOrigin && apiOrigin && pageOrigin !== apiOrigin) return false;
  if (pickerStatus?.browser_upload_available) return false;
  return true;
}

export function parseContentDispositionFilename(header, fallback = 'project.beamweft') {
  const clean = value => {
    const stripped = [...String(value || '')]
      .filter(ch => {
        const code = ch.charCodeAt(0);
        return code >= 0x20 && code !== 0x7f;
      })
      .join('');
    const base = stripped
      .split(/[\\/]/)
      .pop()
      .trim()
      .replace(/^\.+$/, '');
    return base || fallback;
  };
  if (typeof header !== 'string' || !header.trim()) return fallback;
  const utf8Match = /filename\*\s*=\s*(?:UTF-8|utf-8)''([^;\r\n]+)/.exec(header);
  if (utf8Match?.[1]) {
    const raw = utf8Match[1].trim().replace(/^"(.*)"$/, '$1');
    try {
      return clean(decodeURIComponent(raw));
    } catch {
      return clean(raw);
    }
  }
  const quotedMatch = /filename\s*=\s*"((?:\\.|[^"\\])*)"/i.exec(header);
  if (quotedMatch?.[1]) {
    return clean(quotedMatch[1].replace(/\\(.)/g, '$1'));
  }
  const plainMatch = /filename\s*=\s*([^;\r\n]+)/i.exec(header);
  if (plainMatch?.[1]) {
    return clean(plainMatch[1].trim());
  }
  return fallback;
}
