import {invoke} from "@tauri-apps/api/core";
import {open} from "@tauri-apps/plugin-dialog";
import {Markdown} from "./Markdown";
import {candidates} from "./candidates";
const kinds=["交接","长期记忆","短期记忆","目录","链接","数据库","服务器"];
import {projectTree} from "./projectTree";
import {useEffect,useRef,useState} from "react";
import {fetchCtx} from "./render";
import type {Project} from "./types";
import "./handoff.css";

export type Doc = {id:string; title:string; body:string; project:string; name:string; time:number;kind?:string;path?:string;snapshot?:string;shared?:string[];legacy?:boolean};
const day = (d:Doc) => new Date(d.time).toLocaleDateString("sv-SE");
const clock = (d:Doc) => new Date(d.time).toTimeString().slice(0,8);

function access<T>(mode:IDBTransactionMode, run:(s:IDBObjectStore)=>IDBRequest<T>) {
  return new Promise<T>((resolve,reject)=>{
    const open=indexedDB.open("promptdeck-handoffs",1);
    open.onupgradeneeded=()=>open.result.createObjectStore("docs",{keyPath:"id"});
    open.onerror=()=>reject(open.error);
    open.onsuccess=()=>{
      const db=open.result;
      try {
        const tx=db.transaction("docs",mode);
        const req=run(tx.objectStore("docs"));
        tx.oncomplete=()=>resolve(req.result);
        tx.onabort=()=>reject(tx.error);
      } catch(e){reject(e)} finally {db.close()}
    };
  });
}

export async function loadDocs(){
      const saved=await invoke<Doc[]>("records");
      const old=await access<Doc[]>("readonly",s=>s.getAll());
      const keys=new Set(saved.map(d=>d.id));
      return [...saved,...old.filter(d=>!keys.has(d.id)).map(d=>({...d,legacy:true}))].sort((a,b)=>b.time-a.time)
}

export default function Handoff({projects,quick,close,initial="*"}:{initial?:string;projects:Project[];quick:boolean;close:()=>void}){
  const ref=useRef<HTMLDialogElement>(null);
  const [docs,setDocs]=useState<Doc[]>([]);
  const [draft,edit]=useState<Doc|null>(null);
  const [id,pick]=useState("");
  const [project,filter]=useState(initial);
  const [date,setDate]=useState("");
  const [q,search]=useState("");
  const [msg,tell]=useState("");
  const [busy,setBusy]=useState(false);
  const [remove,confirm]=useState(false);
  const [kind,tab]=useState("交接");
  const activeId=useRef("");
  const [view,show]=useState("原文");
  const [live,setLive]=useState("");
  const [liveErr,setLiveErr]=useState("");
  const [raw,setRaw]=useState(false);
  const [paths,setPaths]=useState<string[]>([]);
  const [detail,setDetail]=useState(false);
  const rows=projectTree(projects);
  const children=new Set(rows.filter(r=>r.ancestors.includes(project)).map(r=>r.project.id));
  const names=new Map(rows.map(r=>[r.project.id,r.path]));
  names.set("","未归类");
  for(const d of docs) if(!names.has(d.project)) names.set(d.project,d.name);
  const options=Array.from(names,([key,name])=><option key={key} value={key}>{name}</option>);
  async function refresh(){
    try{
      setDocs(await loadDocs());
    }catch(e){tell("读取失败 "+String(e))}
  }
  async function capture(clipboard=true){
    setBusy(true);tell("");
    try{
      const ctx=await fetchCtx();
      const body=clipboard?ctx.clipboard:"";
      const found=kind==="交接"?candidates(body):[];
      setPaths(found);
      const p=project==="*" ? ctx.project?.id??"" : project;
      edit({id:crypto.randomUUID(),time:0,kind,project:p,name:names.get(p)??"",body,path:found[0]??"",
        title:found[0]?.split(/[\\/]/).pop()??body.trim().split("\n")[0].replace(/^#+\s*/,"").trim().slice(0,64)});
    }catch{tell("读取剪贴板失败，请重新复制文本")}
    finally{setBusy(false)}
  }
  useEffect(()=>{
    const el=ref.current!;
    el.showModal();
    refresh();
    if(quick) capture();
    const update=()=>refresh();
    window.addEventListener("focus",update);
    return ()=>{window.removeEventListener("focus",update);el.close()};
  },[]);
  function matches(d:Doc){
    return project==="*"||project===d.project||children.has(d.project)||
      d.shared?.some(p=>p==="*"||p===project||children.has(p));
  }
  const list=docs.filter(d=>(d.kind??"交接")===kind&&matches(d)&&(!date||day(d)===date)
    &&[d.title,d.body,d.snapshot,d.path].join("\n").toLowerCase().includes(q.trim().toLowerCase()));
  const current=list.find(d=>d.id===id)??list[0];
  activeId.current=current?.id??"";
  useEffect(()=>{confirm(false);show("原文");setRaw(false);setLive("");setLiveErr("")},[current?.id]);
  const text=(view==="最新文件"?live:view==="快照"?current?.snapshot:current?.body)??"";
  const replyLabel=current?.kind&&current.kind!=="交接"?"原始记录":"原始回复";
  const viewLabel=view==="原文"?replyLabel:view==="快照"?"当时快照":"现在磁盘原文";
  const viewHint=view==="原文"
    ? (current?.kind==="交接"?"保存时粘贴的 AI 原始回复":"保存时记录的正文")
    : view==="快照"?"保存那一刻读取到的原文件内容，之后覆盖原文件也不受影响"
    : "现在磁盘上的最新版本，可能已被修改";
  const countOf=(k:string)=>docs.filter(d=>(d.kind??"交接")===k).length;
  function reveal(path:string){
    invoke("reveal_record_source",{path:path.trim()}).catch(e=>tell(String(e)));
  }
  const copy=(value:string,what="内容")=>navigator.clipboard.writeText(value).then(()=>tell("已复制"+what)).catch(()=>tell("请选中正文手动复制"));
  async function openLive(){
    if(!current?.path)return;
    try{
      const latest=await invoke<string>("read_source",{path:current.path});
      if(activeId.current!==current.id)return;
      setLive(latest);setLiveErr("");show("最新文件");tell("");
    }catch(e){
      if(activeId.current!==current.id)return;
      const message=String(e);setLiveErr(message);
      if(current.snapshot!==undefined){show("快照");tell("原文件不可用，已切回快照")}
      else{show("原文");tell("原文件不可用："+message)}
    }
  }
  async function commit(d:Doc,del=false){
    if(busy)return;
    setBusy(true);tell("");
    try{
      if(del){
        await access("readwrite",s=>s.delete(d.id));
        await invoke("remove_record",{id:d.id});
      }else{
        const doc={...d,kind:d.kind??"交接",title:d.title.trim()||"未命名记录",name:names.get(d.project)??d.name,time:d.time||Date.now()};
        delete doc.legacy;
        let warning="";
        if(doc.path && doc.snapshot===undefined){
          try{
            doc.snapshot=await invoke<string>("read_source",{path:doc.path});
            if(!doc.body.trim())doc.body=doc.path;
          }catch(e){
            // 路径写错或文件已不在时，至少把正文存下来，不要整条丢掉
            warning="原文件读不到，正文已保存但没有快照："+String(e);
          }
        }
        await invoke("save_record",{doc});
        if(d.legacy)await access("readwrite",s=>s.delete(d.id));
        if(!matches(doc))filter(doc.project);
        tab(doc.kind);search("");setDate("");pick(doc.id);show("原文");
        if(warning)tell(warning);
      }
      edit(null);confirm(false);await refresh();
    }catch(e){tell("未能完成操作 · "+String(e))}
    finally{setBusy(false)}
  }
  async function selectFile(){
    try{
      const path=await open({multiple:false,filters:[{name:"文档",extensions:["md","markdown","txt"]}]});
      if(draft&&path){setPaths([...new Set([...paths,path])]);edit({...draft,path,title:draft.title||path.split(/[\\/]/).pop()||""})}
    }catch(e){tell(String(e))}
  }
  const msgError=/失败|不可用|未能/.test(msg);
  return <dialog ref={ref} className="handoff" onCancel={e=>{
    e.preventDefault();
    if(busy)return;
    if(draft){edit(null);return}
    if(detail&&window.matchMedia("(max-width: 760px)").matches){setDetail(false);return}
    close();
  }}>
    <header className="dlg-head">
      <div className="dlg-title">
        <strong>{draft?`${draft.kind??"交接"} · 编辑`:"交接与资料"}</strong>
        <small className={msgError?"error":""}>{msg||(draft?"正文与文件快照分开保存":"本地保存 · 包含下级项目")}</small>
      </div>
      {!draft&&<div className="dlg-actions">
        <button className="ui-btn sm" disabled={busy} onClick={()=>capture(false)}>新建</button>
        <button className="ui-btn sm" disabled={busy} onClick={()=>capture()}>从剪贴板保存</button>
        <button className="ui-btn sm ghost" onClick={close}>关闭</button>
      </div>}
    </header>
    {draft?<form className="dlg-body" onSubmit={e=>{e.preventDefault();commit(draft)}}>
      <div className="hd-form-row">
        <label className="ui-field"><span>所属项目</span>
          <select className="ui-select" value={draft.project} onChange={e=>edit({...draft,project:e.target.value})}>{options}</select>
        </label>
        <label className="ui-field hd-grow"><span>标题</span>
          <input className="ui-input" autoFocus placeholder="标题" value={draft.title} onChange={e=>edit({...draft,title:e.target.value})}/>
        </label>
      </div>
      {(draft.kind??"交接")==="交接"&&draft.snapshot===undefined&&<div className="hd-form-row">
        <label className="ui-field hd-grow"><span>保存时保留文件快照（可选）</span>
          <select className="ui-select" value={draft.path??""} onChange={e=>edit({...draft,path:e.target.value})}>
            <option value="">只保存正文，不关联文件</option>{paths.map(p=><option key={p} value={p}>快照 · {p}</option>)}
          </select>
        </label>
        <button type="button" className="ui-btn" onClick={selectFile}>选择文件</button>
      </div>}
      {["数据库","服务器"].includes(draft.kind??"")&&<div className="ui-notice warn">仅记录环境、地址和端口。资料为明文，请勿保存密码或令牌。</div>}
      <label className="ui-field hd-grow hd-body-field"><span>正文（AI 原始回复或资料内容，不包含路径）</span>
        <textarea className="ui-textarea ui-scroll" placeholder={kind==="目录"?"填写本机目录的完整路径":kind==="链接"?"填写网址":"粘贴内容或输入资料"} value={draft.body} onChange={e=>{
          const body=e.target.value;
          const found=draft.kind==="交接"&&!draft.path&&!draft.body?candidates(body):[];
          if(found.length)setPaths(found);
          edit({...draft,body,path:draft.path||found[0]||""})
        }}/>
      </label>
      {draft.shared&&!draft.shared.includes("*")&&<div className="shares ui-scroll">{rows.filter(r=>r.project.id!==draft.project).map(({project:p,path})=>
        <label key={p.id}><input type="checkbox" checked={draft.shared?.includes(p.id)} onChange={e=>edit({...draft,shared:e.target.checked?[...draft.shared!,p.id]:draft.shared!.filter(k=>k!==p.id)})}/>{path}</label>)}</div>}
      <div className="hd-form-row hd-share-row">
        <label className="ui-field"><span>共享范围</span>
          <select className="ui-select" value={draft.shared?.includes("*")?"global":draft.shared?"some":"private"}
            onChange={e=>edit({...draft,shared:e.target.value==="global"?["*"]:e.target.value==="some"?[]:undefined})}>
            <option value="private">仅所属项目</option><option value="some">指定共享</option><option value="global">全部项目可见</option>
          </select>
        </label>
        <small className="hd-form-hint">{draft.path?"保存时保留快照":"默认不共享"}</small>
        <span className="spacer"/>
        <button type="button" className="ui-btn" disabled={busy} onClick={()=>edit(null)}>取消</button>
        <button className="ui-btn primary" disabled={busy||(!draft.body.trim()&&!draft.path)}>保存</button>
      </div>
    </form>:<>
      <div className="dlg-body">
        <section className="hd-types">
          {kinds.map(k=><button key={k} className="ui-chip" aria-pressed={k===kind} onClick={()=>{tab(k);search("");setDate("");tell("");setDetail(false)}}>{k}<span className="hd-count">{countOf(k)}</span></button>)}
        </section>
        <section className="hd-filters">
          <label className="ui-field"><span>项目</span>
            <select className="ui-select" value={project} onChange={e=>{filter(e.target.value);setDetail(false)}}><option value="*">全部项目</option>{options}</select>
          </label>
          <label className="ui-field"><span>日期</span><input className="ui-input" type="date" value={date} onChange={e=>{setDate(e.target.value);setDetail(false)}}/></label>
          <label className="ui-field hd-grow"><span>关键字</span>
            <input className="ui-input" type="search" placeholder="搜索标题、正文、路径或快照" value={q} onChange={e=>{search(e.target.value);setDetail(false)}}/>
          </label>
        </section>
        <div className={"hd-grid"+(detail?" show-detail":"")}>
          <nav className="ui-scroll">
            {list.map((d,i)=><div key={d.id}>
              {(!i||day(d)!==day(list[i-1]))&&<small className="hd-day">{day(d)}</small>}
              <button className="hd-item" aria-pressed={current===d} onClick={()=>{pick(d.id);tell("");setDetail(true)}}>
                <span className="hd-item-title">{d.title}</span>
                <small>{clock(d)} · {names.get(d.project)} {d.shared?.length?"· 共享":""}</small>
              </button>
            </div>)}
            {!list.length&&<div className="ui-empty">暂无匹配的{kind}记录</div>}
          </nav>
          {current?<article>
            <div className="hd-article-head">
              <button className="ui-btn sm ghost hd-back" onClick={()=>setDetail(false)}>← 返回列表</button>
              <b title={current.title}>{current.title}</b>
              <small>{names.get(current.project)} · {day(current)} {clock(current)}</small>
            </div>
            <section className="views">
              <button className="ui-chip" aria-pressed={view==="原文"} onClick={()=>{show("原文");setLiveErr("");tell("")}}>{replyLabel}</button>
              {current.snapshot!==undefined&&<button className="ui-chip" aria-pressed={view==="快照"} onClick={()=>{show("快照");setLiveErr("");tell("")}}>当时快照</button>}
              {current.path&&<button className="ui-chip" aria-pressed={view==="最新文件"} onClick={openLive}>现在磁盘原文</button>}
              <button className="ui-chip" onClick={()=>setRaw(!raw)}>{raw?"排版":"源码"}</button>
            </section>
            <p className="hd-view-hint">{viewHint}</p>
            {current.path&&<button className="ui-btn sm ghost source" title={current.path} onClick={()=>copy(current.path!,"路径")}>复制路径 · {current.path}</button>}
            {liveErr&&<div className="ui-notice error">原文件不可用：{liveErr}{current.snapshot!==undefined?" · 可继续阅读当时快照":""}</div>}
            {raw?<pre className="hd-raw ui-scroll">{text}</pre>:<Markdown key={current.id+view} body={text}/>}
            <section className="hd-actions">
              {remove?<>
                <span className="hd-confirm">删除这条记录？</span>
                <button className="ui-btn sm" onClick={()=>confirm(false)}>取消</button>
                <button className="ui-btn sm danger" disabled={busy} onClick={()=>commit(current,true)}>确认删除记录</button>
              </>:<>
                <button className="ui-btn primary sm" onClick={()=>copy(text,viewLabel)}>复制{viewLabel}</button>
                {(current.path||kind==="目录")&&<button className="ui-btn sm" onClick={()=>reveal(current.path||current.body)}>打开目录</button>}
                <button className="ui-btn sm" onClick={()=>{tell("");setPaths([...new Set([...(current.path?[current.path]:[]),...candidates(current.body)])]);edit(current)}}>编辑</button>
                <button className="ui-btn sm ghost danger" onClick={()=>confirm(true)}>删除</button>
              </>}
            </section>
          </article>:<p className="ui-empty hd-none">左侧选择一条记录查看</p>}
        </div>
      </div>
    </>}
  </dialog>
}
