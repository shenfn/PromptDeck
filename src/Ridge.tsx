import {useEffect,useRef,useState} from "react";
import {invoke} from "@tauri-apps/api/core";
import type {Project} from "./types";
import {projectTree} from "./projectTree";
import {loadDocs,type Doc} from "./Handoff";
import {Markdown} from "./Markdown";
import {art} from "./landscape";
import "./ridge.css";

type Entry={name:string;owner:string;path?:string;body?:string;kind:string;date:string};
type Props={projects:Project[];active?:string;current?:Project;browse:(s:string)=>void;activate:(s:string)=>Promise<void>;compose:(s:string)=>void;settings:()=>void;commands:()=>void;inbox:()=>void;vault:()=>void;records:(s:string)=>void;api:{current:(title:string)=>void}};
const read=(path:string)=>invoke<string>("read_source",{path});
export default function Ridge(a:Props){
 const canvas=useRef<HTMLCanvasElement>(null),drawer=useRef<HTMLDialogElement>(null);
 const [docs,setDocs]=useState<Doc[]>([]),[heading,setHeading]=useState(""),[query,search]=useState("");
 const [memory,remember]=useState(""),[entry,select]=useState<Entry>(),[body,show]=useState("");
 const [notice,tell]=useState(""),[fault,error]=useState("");
 const [planned,plan]=useState<string[]>([]);
 const rows=projectTree(a.projects),p=a.current,index=rows.findIndex(r=>r.project.id===p?.id);
 const label=(id?:string)=>rows.find(r=>r.project.id===id)?.path??"未归类";
 const active=p?.id===a.active;
 const notes=p?.notes??[],memo=notes.find(n=>n.includes("项目记忆"))??notes.find(n=>n.endsWith("00-索引.md"));
 useEffect(()=>{
   const reload=()=>loadDocs().then(setDocs).catch(()=>error("读取项目资料失败"));
   void reload();window.addEventListener("focus",reload);
   invoke<string>("vault_plan",{path:null}).then(raw=>{if(raw)plan(JSON.parse(raw).groups.filter((g:{files:string[];skip?:string[]})=>g.files.length>(g.skip?.length??0)).map((g:{name:string})=>g.name))}).catch(()=>error("无法读取初始化方案"));
   return ()=>window.removeEventListener("focus",reload);
 },[]);
 useEffect(()=>{
   let valid=true;remember("");
   if(canvas.current)art(canvas.current,Math.max(0,index));
   if(memo)read(memo).then(s=>{if(valid)remember(s)}).catch(()=>{if(valid)error("记忆文件路径失效，请检查项目档案")});
   return ()=>{valid=false};
 },[memo,index,p?.id]);
 useEffect(()=>{
   const key=(e:KeyboardEvent)=>{if(e.key==="/"&&!document.querySelector("dialog[open]")){e.preventDefault();open("搜索资料")}};
   window.addEventListener("keydown",key);return ()=>window.removeEventListener("keydown",key);
 },[]);
 useEffect(()=>{if(!notice)return;const timer=setTimeout(()=>tell(""),2100);return ()=>clearTimeout(timer)},[notice]);
 useEffect(()=>{
   let valid=true;
   if(entry?.path&&entry.body===undefined&&entry.kind!=="目录"){
     show("正在读取…");read(entry.path).then(s=>{if(valid)show(s)}).catch(e=>{if(valid)show("原文件不可用 "+String(e))});
   }else show(entry?.body??entry?.path??"");
   return ()=>{valid=false};
 },[entry]);
 function open(title:string,e?:Entry){
   setHeading(title);select(e);search("");tell("");
   const d=drawer.current!;if(!d.open)d.showModal();d.scrollTop=0;
   setTimeout(()=>d.querySelector("input")?.focus(),0)
 }
 useEffect(()=>{a.api.current=open;return()=>{a.api.current=()=>{}}},[]);
 function go(id:string){a.browse(id);drawer.current?.close()}
 async function copy(text:string){try{await navigator.clipboard.writeText(text);tell("已复制")}catch{tell("复制失败，请手动选择文字")}}
 const linked:Entry[]=rows.flatMap(({project})=>(project.notes??[]).map(path=>{
   const name=path.split(/[\\/]/).pop()!.replace(/\.md$/i,"");
   const date=name.match(/(20\d\d)(\d\d)(\d\d)/)?.slice(1).join(".")??"";
   return {path,name,owner:project.id,date,kind:/交接|handoff/i.test(name)?"交接":"笔记"}
 }));
 const saved:Entry[]=docs.map(d=>({name:d.title,owner:d.project,kind:d.kind??"交接",body:d.body+(d.snapshot?"\n\n## 保存时的快照\n"+d.snapshot:""),path:d.path,date:new Date(d.time).toLocaleDateString("sv-SE").split("-").join(".")}));
 const own=[...saved,...linked].filter(e=>e.owner===p?.id);
 const history=own.filter(e=>e.kind==="交接").sort((x,y)=>y.date.localeCompare(x.date));
 const mainMemory=own.find(e=>memo&&e.path===memo)??own.find(e=>e.kind==="长期记忆");
 const summary=(memory||mainMemory?.body||"").split("\n").find(s=>s.trim()&&!s.startsWith("#")&&!s.startsWith("|"));
 const dirs=new Map<string,string>();
 if(p?.paths.windows.workspace)dirs.set(p.paths.windows.workspace,"工作区");
 for(const line of memory.split("## 核对依据")[0].split("\n")){
   const m=line.match(/^- (.+?) · ([A-Za-z]:\\.+)$/);if(m&& !/\.md$/i.test(m[2]))dirs.set(m[2].trim(),m[1]);
 }
 for(const e of own)if(e.kind==="目录"&&e.body)dirs.set(e.body.trim(),e.name);
 const pending=planned.filter(n=>!rows.some(r=>r.path.split(" / ").join("/")===n));
 const match=(s:string)=>s.toLowerCase().includes(query.trim().toLowerCase());
 const hits=(heading==="项目资料"?own:[...linked,...saved]).filter(e=>match([e.name,label(e.owner),e.kind,e.path,e.body].join(" ")));
 const item=(e:Entry,i:number)=><button className="paper" key={i} onClick={()=>open(e.name,e)}><i>{String(i+1).padStart(2,"0")}</i><span><strong>{e.name}</strong><small>{e.date}　{e.kind} · {label(e.owner)}</small></span>↗</button>;
 return <div className="ridge-page">
 <div className="wrap">
 <nav>{rows.map(r=><button key={r.project.id} title={r.path} className={p===r.project?"active":""} onClick={()=>go(r.project.id)}>{r.project.name}</button>)}</nav>
 {p&&<><div className="hero"><canvas ref={canvas}/><small>{active?"当前工作项目":"临时浏览　/　当前项目为 "+label(a.active)}</small>
 <h1>{p.name}</h1><p>{summary??history[0]?.name??"在项目资料中添加长期记忆，或从 Obsidian 关联项目笔记。"}</p>
 <div className="line"><button className="solid" onClick={()=>a.compose(p.id)}>接手项目　↗</button>
 {mainMemory&&<button onClick={()=>open(mainMemory.name,mainMemory)}>阅读项目记忆</button>}
 {!active&&<button onClick={()=>a.activate(p.id)}>设为当前</button>}
 <button onClick={()=>a.records(p.id)}>管理资料</button></div><div className="serial">PD　/　{String(index+1).padStart(2,"0")}</div></div></>}
 <footer><span>已载入 {rows.length} 个项目　{fault}</span><button className="right" onClick={a.vault}>{pending.length?"待导入 "+pending.length+" 个项目 · 核对方案　↗":"Obsidian 初始化　↗"}</button></footer>
 {p?<main><section><div className="line"><h2>最近交接</h2><small className="right">{history.length} 份</small></div>
 {history.length?history.slice(0,4).map(item):<p>暂无交接记录。可通过「管理资料」保存交接。</p>}
 <button className="paper" onClick={()=>open("项目资料")}>浏览项目资料 · {own.length}　→</button></section>
 <section><div className="line"><h2>源码与目录</h2><small className="right">点击复制路径</small></div>
 {[...dirs].map(([path,name])=><button className="path" key={path} title={path} onClick={()=>copy(path)}><svg width="21" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6"><path d="M2 6Q2 4 4 4H10L13 7H20Q22 7 22 9V18Q22 20 20 20H4Q2 20 2 18Z M2 10H22"/></svg><span>{name}<code>{path.split(/[\\/]/).pop()}</code></span><em>⧉</em></button>)}
 {!dirs.size&&<button className="ui-btn" onClick={a.settings}>配置项目工作区　→</button>}</section></main>
 :<div className="start-empty"><div className="ui-empty">还没有项目档案。创建第一个项目后，这里会显示项目主页。</div><button className="ui-btn primary" onClick={a.settings}>创建第一个项目</button></div>}
 </div>
 <dialog ref={drawer} className="ridge-drawer"><div className="line"><h2>{heading}</h2><button className="ui-btn ghost sm right" onClick={()=>drawer.current?.close()}>关闭 ×</button></div>
 {entry?<><small className="entry-meta">{label(entry.owner)} · {entry.kind}　{entry.date}</small><Markdown body={body}/><div className="line drawer-actions"><button className="ui-btn primary" onClick={()=>copy(body)}>复制内容</button>{entry.path&&<button className="ui-btn" onClick={()=>copy(entry.path!)}>复制路径</button>}<button className="ui-btn ghost" onClick={()=>open("搜索资料")}>返回搜索</button></div></>:<>
 <input className="ui-input" placeholder={heading==="全部项目"?"查找项目":"搜索标题、关联路径和已保存正文"} value={query} onChange={e=>search(e.target.value)}/>
 {heading==="全部项目"?rows.filter(r=>match(r.path)).map(r=><button className="paper" key={r.project.id} onClick={()=>go(r.project.id)}><span><strong>{r.path}</strong><small>{r.project.id===a.active?"● 当前项目":"点击进入项目主页"}</small></span>→</button>):hits.length?hits.map(item):<p className="ui-empty">未找到匹配资料</p>}</>}
 {notice&&<p className="drawer-notice">{notice}</p>}
 </dialog>{notice&&<span className="hint">{notice}</span>}
 </div>
}
