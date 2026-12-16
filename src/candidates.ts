// 把 AI 回复里的 file:///D:/... 这类链接还原成本机路径
function localize(text:string){
  return text
    .replace(/file:\/{2,3}(?:localhost\/)?([a-zA-Z]:[\\/])/gi,"$1")
    .replace(/%20/g," ");
}

export function candidates(body:string){
  const text=localize(body);
  // 前面不能紧挨字母数字，否则 "file:" 里的 "e:" 会被当成盘符
  const paths=text.match(/(?<![A-Za-z0-9])(?:[a-zA-Z]:[\\/])[^\r\n<>"|?*]*?\.(?:markdown|md|txt)(?![\w.])/gi)??[];
  return [...new Set(paths)].sort((a,b)=>Number(/交接|handoff/i.test(b))-Number(/交接|handoff/i.test(a)));
}
