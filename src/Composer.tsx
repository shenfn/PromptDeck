import {useEffect,useRef,useState} from "react";
import {invoke} from "@tauri-apps/api/core";
import {loadDocs,type Doc} from "./Handoff";
import {tasks,eligible,defaults,resolvePath,material} from "./compose";
import {projectTree} from "./projectTree";
import {renderTemplate,extractInputs,todayStr} from "./render";
import type {Project,Prompt} from "./types";
import "./composer.css";

type Props={initial:string;projects:Project[];prompts:Prompt[];close:()=>void};

export default function Composer({initial,projects,prompts,close}:Props){
  const dialog=useRef<HTMLDialogElement>(null);
  const [id,choose]=useState(initial);
  const [data,load]=useState<Doc[]>();
  const [error,fail]=useState("");
  const [chat,mode]=useState(false);
  const [task,preset]=useState("0");
  const rows=projectTree(projects);
  const p=projects.find(x=>x.id===id);
  const templates=[...tasks,...prompts.map(t=>[t.title,t.body])];
  useEffect(()=>{
    const el=dialog.current!;
    el.showModal();
    loadDocs().then(load).catch(e=>fail(String(e)));
    return ()=>el.close();
  },[]);
  return <dialog ref={dialog} className="handoff composer" onCancel={close}>
    <header className="dlg-head">
      <div className="dlg-title"><strong>接手项目</strong><small>临时选择不会切换当前项目</small></div>
      <div className="dlg-actions"><button className="ui-btn sm ghost" onClick={close}>关闭</button></div>
    </header>
    <div className="dlg-body">
      <section className="composer-bar">
        <label className="ui-field"><span>项目（仅本次使用）</span>
          <select className="ui-select" aria-label="项目" value={p?.id??""} onChange={e=>choose(e.target.value)}>
            <option value="" disabled>选择项目</option>
            {rows.map(r=><option key={r.project.id} value={r.project.id}>{r.path}</option>)}
          </select>
        </label>
        <label className="ui-field"><span>任务模板</span>
          <select className="ui-select" aria-label="任务模板" value={task} onChange={e=>preset(e.target.value)}>
            {templates.map(([name],i)=><option key={i} value={i}>{i>=tasks.length?"指令 · ":""}{name}</option>)}
          </select>
        </label>
        <div className="ui-field"><span>模式</span>
          <div className="mode-switch">
            <button type="button" className="ui-chip" aria-pressed={!chat} onClick={()=>mode(false)}>本地 Agent</button>
            <button type="button" className="ui-chip" aria-pressed={chat} onClick={()=>mode(true)}>纯聊天</button>
          </div>
        </div>
      </section>
      {error?<div className="ui-notice error">读取资料失败 · {error}</div>
        :!p?<div className="ui-empty">请先选择项目。没有项目时可在管理中心新建。</div>
        :!data?<div className="ui-empty">正在读取资料…</div>:
        <Builder key={id+"/"+task+"/"+chat} p={p} projects={projects} docs={eligible(data,p.id)}
          chat={chat} template={templates[Number(task)]?.[1]??""}/>}
    </div>
  </dialog>
}

function Builder({p,projects,docs,chat,template}:{p:Project;projects:Project[];docs:Doc[];chat:boolean;template:string}){
  const [selected,setSelected]=useState(()=>defaults(docs,p.id));
  const platform=navigator.platform.startsWith("Mac")?"macos":"windows";
  const {workspace,contextPaths}=p.paths[platform];
  const configured=contextPaths.filter(Boolean).map(path=>resolvePath(workspace,path));
  const files=[...new Set([...configured,...(p.notes??[])])];
  const [paths,setPaths]=useState<string[]>(chat?[]:configured);
  const [contents,store]=useState<Record<string,string>>({});
  const [errors,setErrors]=useState<Record<string,string>>({});
  const [values,fill]=useState<Record<string,string>>({});
  const [extra,note]=useState("");
  const [edited,edit]=useState<{source:string;text:string}>();
  const [status,tell]=useState("");
  const rows=projectTree(projects);
  const labels=new Map(rows.map(r=>[r.project.id,r.path]));
  function toggle(list:string[],key:string){return list.includes(key)?list.filter(k=>k!==key):[...list,key]}
  async function selectFile(path:string){
    setPaths(prev=>toggle(prev,path));
    if(!chat||paths.includes(path)||contents[path]!==undefined)return;
    setErrors(prev=>({...prev,[path]:""}));
    try{
      const body=await invoke<string>("read_source",{path});
      store(prev=>({...prev,[path]:body}));
    }catch(e){setErrors(prev=>({...prev,[path]:String(e)}))}
  }
  const context=paths.map(path=>chat?"### "+path.split(/[\\/]/).pop()+"\n"+(contents[path]??""):path).join("\n");
  const taskText=chat&&template===tasks[2][1]? "请根据提供的资料为「{{project}}」撰写中文交接文档，列出进度、风险、证据、下一步及验收要求。直接输出 Markdown 正文。":template;
  const result=renderTemplate(taskText,{platform,workspace,context,clipboard:values["剪贴板内容"]??"",date:todayStr(),
    activeProjectId:p.id,project:p,sharedDir:""},Object.fromEntries(Object.entries(values).filter(([,v])=>v.trim())));
  const refs=docs.filter(d=>selected.includes(d.id)).map(d=>material(d,chat,d.project===p.id?undefined:labels.get(d.project)??d.name));
  const source=[result.text,extra.trim(), "## 项目资料\n"+labels.get(p.id)+" · "+todayStr(),
    !chat&&workspace&&!/\{\{\s*workspace\s*\}\}/i.test(template)?"工作区 "+workspace:"",
    context&&!/\{\{\s*context\s*\}\}/i.test(template)?"## 参考文档\n"+context:"",
    ...refs,chat?"仅依据以上提供的内容作答，无法核实的事项请标明。":"请以本地实际文件为准，区分历史记录与当前状态。"]
    .filter(Boolean).join("\n\n");
  const text=edited?.source===source?edited.text:source;
  const pending=chat&&paths.some(path=>contents[path]===undefined);
  const missing=[...result.missing,...result.pending];
  const clip=/\{\{\s*clipboard\s*\}\}/i.test(template);
  if(clip&&!values["剪贴板内容"]?.trim())missing.push("剪贴板内容");
  const blocked=pending||!!missing.length||!text.trim();
  useEffect(()=>tell(""),[text]);
  const copy=()=>navigator.clipboard.writeText(text).then(()=>tell("已复制，可粘贴到新会话")).catch(()=>tell("复制失败，请在预览内全选复制"));
  return <>
    <div className="compose-grid">
      <aside className="ui-scroll">
        <section className="compose-sec">
          <h4>本轮要求</h4>
          <textarea className="ui-textarea" rows={2} placeholder="可选，例如只检查退款链路" value={extra} onChange={e=>note(e.target.value)}/>
        </section>
        {[...extractInputs(template),...(clip?["剪贴板内容"]:[])].map(k=>
          <label key={k} className="ui-field"><span>{k}</span>
            <input className="ui-input" value={values[k]??""} onChange={e=>fill({...values,[k]:e.target.value})}/>
          </label>)}
        <section className="compose-sec">
          <h4>参考文件 <small>{chat?"勾选后读取正文":"仅附路径，不附正文"}</small></h4>
          {files.length>0?files.map(path=><label key={path} title={path} className={"compose-check"+(paths.includes(path)?" checked":"")}>
            <input type="checkbox" checked={paths.includes(path)} onChange={()=>selectFile(path)}/>
            <span>{path.split(/[\\/]/).pop()}</span>
            {paths.includes(path)&&errors[path]&&<small>读取失败，请取消勾选 · {errors[path]}</small>}
          </label>):<p className="compose-hint">该项目未配置上下文路径或关联笔记。</p>}
          <p className="compose-hint">Obsidian 笔记按需勾选；纯聊天模式勾选后才读取正文。</p>
        </section>
        <section className="compose-sec">
          <h4>项目记录 <small>{selected.length} / {docs.length}</small></h4>
          {!docs.length&&<p className="compose-hint">暂无交接或记忆</p>}
          {docs.map(d=><label key={d.id} className={"compose-check"+(selected.includes(d.id)?" checked":"")}>
            <input type="checkbox" checked={selected.includes(d.id)} onChange={()=>setSelected(toggle(selected,d.id))}/>
            <span>{d.title}</span>
            <small className="compose-meta">{d.kind??"交接"} · {new Date(d.time).toLocaleDateString()} {d.project!==p.id?" · 来自 "+(labels.get(d.project)??d.name):""}</small>
          </label>)}
        </section>
      </aside>
      <article className="compose-preview">
        <div className="compose-preview-head">
          <span>最终 Prompt</span>
          <small>可编辑；调整左侧选项后会重新生成预览</small>
        </div>
        <textarea className="ui-textarea ui-scroll" aria-label="最终提示词" onKeyDown={e=>{if(e.ctrlKey&&e.key==="Enter"&&!blocked){e.preventDefault();void copy()}}} value={text} onChange={e=>edit({source,text:e.target.value})}/>
      </article>
    </div>
    <div className="compose-foot">
      <span className={"compose-status"+((missing.length||pending)&&!status?" warn":"")}>
        {status||(missing.length?"待填写 "+missing.join("、"):pending?"等待文件正文或取消勾选":chat?"含选中正文与快照，复制前检查敏感信息":"附原文和路径，不附快照正文")}
      </span>
      <span className="compose-count">{text.length.toLocaleString()} 字符</span>
      <button className="ui-btn primary" disabled={blocked} onClick={copy}>复制 Prompt</button>
    </div>
  </>;
}
