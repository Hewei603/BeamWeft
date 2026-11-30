export function projectFileUrl(value) {
  const url=new URL(value);
  if(url.protocol!=='http:' || !['localhost','127.0.0.1','[::1]'].includes(url.hostname) ||
      url.username || url.password || url.hash || !/^\/cases\/[1-9]\d*$/.test(url.pathname) ||
      [...url.searchParams].some(([key,value])=>key!=='model_revision' || !/^[1-9]\d*$/.test(value))) {
    throw Error('打开回执缺少有效工作副本地址。请重新检查连接。');
  }
  return url.href;
}
