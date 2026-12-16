import type {Doc} from "./Handoff";

export const tasks = [
  ["接手项目","请接手「{{project}}」。核对资料和实际源码，说明已完成、未完成、风险和下一步验收方法。本轮先不要修改代码。"],
  ["独立复审","请独立复审「{{project}}」。验证实际可达路径，按严重程度列出问题、证据、复现条件和建议。先不要修改代码。"],
  ["生成交接","请为「{{project}}」生成中文交接文档，包含已完成、未完成、风险、真实路径、验证结果、下一步任务和验收要求。保存到工作区 docs 下的新文件，避免覆盖已有记录。回复完整路径和接手摘要。"],
  ["排查问题","请排查「{{project}}」的问题。区分事实与推测，列出证据、可能原因和下一步验证方法。问题描述：{{input:现象与复现步骤}}"]
];

export function eligible(all:Doc[], project:string){
  return all.filter(d=>["交接","长期记忆","短期记忆","目录","链接"].includes(d.kind??"交接")
    &&(d.project===project||d.shared?.includes("*")||d.shared?.includes(project)))
    .sort((a,b)=>b.time-a.time);
}

export function defaults(docs:Doc[],project:string){
  const latest=docs.find(d=>d.project===project&&(d.kind??"交接")==="交接");
  return docs.filter(d=>d===latest || (d.kind==="长期记忆"&&d.project===project)).map(d=>d.id);
}

export function resolvePath(workspace:string,path:string){
  if(/^(?:[a-z]:[\\/]|[\\/])/i.test(path)||!workspace)return path;
  const sep=workspace.includes("\\")?"\\":"/";
  return workspace.replace(/[\\/]+$/,"")+sep+path.replace(/[\\/]/g,sep);
}

export function material(doc:Doc,chat:boolean,owner?:string){
  const heading="### "+(doc.kind??"交接")+" · "+doc.title+(owner?"（来自 "+owner+"）":"");
  const stamp="记录时间 "+new Date(doc.time).toLocaleString("zh-CN",{hour12:false});
  const snapshot=chat&&doc.snapshot!==undefined?"保存时的快照\n"+doc.snapshot:"";
  const path=!chat&&doc.path?"原文件（可能已更新） "+doc.path:"";
  return [heading,stamp,path,doc.body===doc.path?"":doc.body,snapshot].filter(Boolean).join("\n");
}
