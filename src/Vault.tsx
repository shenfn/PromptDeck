import {useEffect,useRef,useState} from "react";
import {open} from "@tauri-apps/plugin-dialog";
import {invoke} from "@tauri-apps/api/core";
import {prepare,merge,type Proposal,type Row} from "./vaultPlan";
import {projectTree} from "./projectTree";
import type {Project} from "./types";
import {Markdown} from "./Markdown";
import "./handoff.css";
import "./vault.css";

function Note({path,onBack}:{path:string;onBack?:()=>void}){
  const [text,set]=useState("正在读取…");
  const [copied,setCopied]=useState("");
  useEffect(()=>{
    let active=true;
    invoke<string>("read_source",{path}).then(s=>{if(active)set(s)}).catch(e=>{if(active)set("无法打开原文 "+String(e))});
    return ()=>{active=false};
  },[path]);
  return <article>
    <div className="hd-article-head">
      {onBack&&<button className="ui-btn sm ghost hd-back" onClick={onBack}>← 返回列表</button>}
      <b title={path}>{path.split(/[\\/]/).pop()}</b>
    </div>
    <button className="ui-btn sm ghost source" title={path} onClick={()=>navigator.clipboard.writeText(path).then(()=>setCopied("已复制路径")).catch(()=>setCopied("复制失败，请手动选择"))}>复制路径 · {path}</button>
    {copied&&<small className="vault-copy-msg">{copied}</small>}
    <Markdown body={text}/>
  </article>;
}

export function Notes({project,close}:{project:Project;close:()=>void}){
  const ref=useRef<HTMLDialogElement>(null);
  const [q,search]=useState("");
  const [id,pick]=useState("");
  const [detail,setDetail]=useState(false);
  const files=(project.notes??[]).filter(f=>f.toLowerCase().includes(q.toLowerCase()));
  const current=files.includes(id)?id:files[0];
  useEffect(()=>{const d=ref.current!;d.showModal();return ()=>d.close()},[]);
  return <dialog className="handoff vault notes" ref={ref} onCancel={e=>{
    e.preventDefault();
    if(detail&&window.matchMedia("(max-width: 760px)").matches){setDetail(false);return}
    close();
  }}>
    <header className="dlg-head">
      <div className="dlg-title"><strong>{project.name} · Obsidian</strong><small>{files.length} 篇 · 只读原文，不会修改笔记</small></div>
      <div className="dlg-actions"><button className="ui-btn sm ghost" onClick={close}>关闭</button></div>
    </header>
    <div className="dlg-body">
      <section className="hd-filters">
        <label className="ui-field hd-grow"><span>筛选</span><input className="ui-input" type="search" placeholder="搜索文件名或路径" value={q} onChange={e=>{search(e.target.value);setDetail(false)}}/></label>
      </section>
      <div className={"hd-grid"+(detail?" show-detail":"")}>
        <nav className="ui-scroll">
          {files.map(path=><button key={path} className="hd-item" aria-pressed={path===current} onClick={()=>{pick(path);setDetail(true)}} title={path}>
            <span className="hd-item-title">{path.split(/[\\/]/).pop()}</span>
            <small>{path}</small>
          </button>)}
          {!files.length&&<div className="ui-empty">没有匹配的笔记</div>}
        </nav>
        {current?<Note key={current} path={current} onBack={()=>setDetail(false)}/>:<p className="ui-empty hd-none">选择一篇笔记查看原文</p>}
      </div>
    </div>
  </dialog>;
}

export default function Vault({projects,close,done,unsaved}:{projects:Project[];close:()=>void;done:()=>Promise<unknown>;unsaved?:boolean}){
  const ref=useRef<HTMLDialogElement>(null);
  const [before,refreshBefore]=useState(projects);
  const [proposal,keepProposal]=useState<Proposal|undefined>(undefined);
  const [rows,set]=useState<Row[]>([]);
  const [root,base]=useState("");
  const [group,choose]=useState("");
  const [q,search]=useState("");
  const [error,tell]=useState("");
  const [ready,confirm]=useState(false);
  const [backup,finish]=useState("");
  const [busy,wait]=useState(true);
  const [text,change]=useState("");
  const [manual,edit]=useState(false);
  const [peek,preview]=useState("");
  const [detail,setDetail]=useState(false);
  const groups=[...new Set(rows.map(r=>r.target))];
  const selected=rows.filter(r=>r.enabled);
  const visible=rows.filter(r=>r.target===group&&r.path.toLowerCase().includes(q.toLowerCase()));
  const all=visible.length>0&&visible.every(r=>r.enabled);
  const paths=projectTree(before).map(r=>r.path.split(" / ").join("/"));
  const [rename,name]=useState("");
  const skipped=rows.filter(r=>!r.enabled&&!r.invalid).length;
  const invalid=rows.filter(r=>r.invalid).length;
  const memoryCount=selected.filter(r=>r.memory).length;
  const externalCount=selected.filter(r=>r.external).length;
  const newGroups=groups.filter(g=>!paths.includes(g)&&selected.some(r=>r.target===g));
  const mergeGroups=groups.filter(g=>paths.includes(g)&&selected.some(r=>r.target===g));
  const step=backup?4:ready?3:rows.length?2:1;
  function go(g:string){choose(g);name(g);search("");}
  async function scan(dir:string,plan?:Proposal){
    keepProposal(plan);
    wait(true);tell("");
    try{
      const files=await invoke<string[]>("vault_scan",{root:dir});
      const result=prepare(dir,files,plan);
      const invalidRefs=await invoke<string[]>("unavailable_refs",{paths:result.rows.filter(r=>r.external).map(r=>r.path)});
      for(const row of result.rows)if(row.external&&invalidRefs.includes(row.path)){
        row.enabled=false;row.invalid=true;result.missing++;
      }
      result.rows.sort((a,b)=>Number(!!b.memory)-Number(!!a.memory)||Number(!!b.external)-Number(!!a.external));set(result.rows);base(dir);go(result.rows.find(r=>r.enabled)?.target??result.rows[0]?.target??"");
      edit(false);confirm(false);setDetail(false);
      if(result.missing)tell(result.missing+" 个路径未匹配或已失效，已跳过");
      if(!files.length)tell("没有发现 Markdown 笔记");
    }catch(e){tell(String(e))}
    finally{wait(false)}
  }
  async function load(path?:string){
    try{
      const content=await invoke<string>("vault_plan",{path});
      if(!content){wait(false);return}
      const p:Proposal=JSON.parse(content.replace(/^\uFEFF/,""));
      await scan(p.root,p);
    }catch(e){tell(String(e));wait(false)}
  }
  useEffect(()=>{const d=ref.current!;d.showModal();void load();return ()=>d.close()},[]);
  async function select(folder:boolean){
    const path=await open({directory:folder,multiple:false});
    if(typeof path==="string"){if(folder)await scan(path);else await load(path)}
  }
  function move(){
    const target=rename.trim();
    if(!target||target===group)return;
    set(rows.map(r=>r.target===group?{...r,target,memory:false,workspace:""}:r));go(target)
  }
  let result:ReturnType<typeof merge>|undefined,problem="";
  try{result=merge(before,rows)}catch(e){problem=String(e)}
  // 磁盘上的项目档案和打开本窗口时不一样了：重新读一遍再重算清单
  async function resync(){
    wait(true);tell("");
    try{
      const fresh=await invoke<Project[]>("load_projects");
      refreshBefore(fresh);
      await scan(root,proposal);
    }catch(e){tell(String(e));wait(false)}
  }
  async function apply(){
    if(!result||busy)return;
    if(unsaved){tell("请先保存或撤销「项目设置」里的改动，再做初始化");return}
    wait(true);tell("");
    try{
      const path=await invoke<string>("vault_apply",{before,projects:result.projects});
      finish(path);await done()
    }catch(e){
      void invoke("js_log",{msg:"vault_apply 失败: "+String(e)}).catch(()=>{});
      tell(String(e));
    }
    finally{wait(false)}
  }
  const copyText=(value:string,label:string)=>navigator.clipboard.writeText(value).then(()=>tell("已复制"+label)).catch(()=>tell("复制失败，请手动选择文字"));
  const prompt="请只读分析目录 "+root+" 中的 Markdown。按业务项目归类，识别子项目，排除私人、过时及敏感笔记。只返回 JSON，文件名相对所选目录，skip 为 files 中默认不选的路径。不得修改文件，不输出凭据。格式 "+JSON.stringify({root,groups:[{name:"项目/子项目",files:["目录/笔记.md"],skip:[],workspace:""}]});
  const msgError=/失败|不可用|未能|失效|无效|错误|已变化|不能|找不到/.test(error||problem);
  const alert=problem||(msgError?error:"");
  return <dialog className="handoff vault" ref={ref} onCancel={e=>{
    e.preventDefault();
    if(busy)return;
    if(peek){preview("");return}
    if(ready){confirm(false);return}
    if(manual){edit(false);return}
    if(detail&&window.matchMedia("(max-width: 760px)").matches){setDetail(false);return}
    close();
  }}>
    <header className="dlg-head">
      <div className="dlg-title">
        <strong>Obsidian 初始化</strong>
        <small className={msgError?"error":""}>{busy?"处理中…":error||problem||"只建立引用，不修改笔记，确认前不写入"}</small>
      </div>
      <div className="dlg-actions"><button className="ui-btn sm ghost" disabled={busy} onClick={close}>关闭</button></div>
    </header>
    <ol className="vault-steps">
      {["选择来源","校对归属","确认执行","完成"].map((label,i)=><li key={label} className={step===i+1?"current":step>i+1?"done":""}><i>{step>i+1?"✓":i+1}</i>{label}</li>)}
    </ol>
    {unsaved&&!backup&&<div className="ui-notice warn vault-alert">「项目设置」里有未保存的改动，初始化会以磁盘上已保存的档案为准。请先保存或撤销改动再做初始化。</div>}
    {alert&&<div className="ui-notice error vault-alert">{alert}
      {/已变化/.test(alert)&&<button className="ui-btn sm" disabled={busy} onClick={()=>void resync()}>按最新档案重新生成清单</button>}
    </div>}
    {backup?<>
      <div className="dlg-body">
        <article className="vault-done">
          <h3>已关联 {result?.added} 篇笔记</h3>
          <p>在项目档案中点「笔记」预览原文，或点「接手项目」选择参考笔记。</p>
          <div className="ui-notice ok">本次新增 {result?.added??0} 篇引用 · 当前共 {result?.projects.length??0} 个项目 · 再次导入不会重复添加</div>
          <div className="vault-backup">
            <small>导入前备份（原 projects.json）</small>
            <code>{backup}</code>
            <button className="ui-btn sm" onClick={()=>copyText(backup,"备份路径")}>复制备份路径</button>
          </div>
        </article>
      </div>
      <div className="dlg-foot"><span className="spacer"/><button className="ui-btn primary" disabled={busy} onClick={close}>完成</button></div>
    </>:peek?<div className="dlg-body">
      <Note key={peek} path={peek} onBack={()=>preview("")}/>
    </div>:ready?<>
      <div className="dlg-body">
        <div className="vault-confirm ui-scroll">
          <h3>确认导入清单</h3>
          <div className="ui-notice">确认前不会写入任何文件。执行时会先备份当前 projects.json，再保存合并后的项目档案；已有工作区和项目 ID 会保留。</div>
          <div className="vault-summary">
            <div><b>{newGroups.length}</b><span>新建项目</span></div>
            <div><b>{mergeGroups.length}</b><span>合并已有</span></div>
            <div><b>{result?.added??0}</b><span>新增引用</span></div>
            <div><b>{skipped}</b><span>跳过笔记</span></div>
            <div><b>{invalid}</b><span>失效路径</span></div>
            <div><b>{memoryCount}</b><span>默认记忆</span></div>
            <div><b>{externalCount}</b><span>外部引用</span></div>
          </div>
          <div className="vault-groups">
            {groups.map(g=>{
              const chosen=selected.filter(r=>r.target===g);
              if(!chosen.length)return null;
              const ext=chosen.filter(r=>r.external).length;
              return <div key={g} className="vault-group-row">
                <span className={"ui-tag "+(paths.includes(g)?"merge":"new")}>{paths.includes(g)?"合并":"新建"}</span>
                <strong>{g}</strong>
                <small>{chosen.length} 篇 · 默认记忆 {chosen.filter(r=>r.memory).length} 篇{ext?` · 外部引用 ${ext} 篇`:""}</small>
              </div>;
            })}
          </div>
        </div>
      </div>
      <div className="dlg-foot">
        <span>已有工作区优先保留；重复路径不会重复添加。</span>
        <span className="spacer"/>
        <button className="ui-btn" disabled={busy} onClick={()=>confirm(false)}>返回调整</button>
        <button className="ui-btn primary" disabled={busy} onClick={apply}>确认执行</button>
      </div>
    </>:<>
      <div className="dlg-body">
        <section className="vault-source">
          <button className="ui-btn" disabled={busy} onClick={()=>select(true)}>选择笔记目录</button>
          <button className="ui-btn" disabled={busy} onClick={()=>select(false)}>打开 JSON 方案</button>
          <button className="ui-btn" disabled={!root||busy} onClick={()=>edit(!manual)}>{manual?"返回预览":"外部 AI 归类"}</button>
          <small className="vault-root" title={root}>{root||"尚未选择目录"}</small>
        </section>
        {manual?<div className="vault-manual">
          <p>复制要求给能访问该目录的本地 Agent，再粘贴它返回的 JSON。确认前不会写入任何文件。</p>
          <button className="ui-btn" onClick={()=>copyText(prompt,"分析要求")}>复制分析要求</button>
          <textarea className="ui-textarea ui-scroll" value={text} onChange={e=>change(e.target.value)} placeholder="粘贴 Agent 返回的 JSON 方案"/>
          <button className="ui-btn primary" onClick={()=>{try{const p=JSON.parse(text);if(p.root!==root)throw Error("目录不匹配");void scan(root,p)}catch(e){tell(String(e))}}}>校验并预览</button>
        </div>
        :!rows.length?<div className="ui-empty">选择一个 Obsidian 项目目录，或载入 Agent 生成的 JSON 方案。只扫描 Markdown 文件，不会修改原笔记。</div>:<>
        <div className={"hd-grid"+(detail?" show-detail":"")}>
          <nav className="ui-scroll">
            {groups.map(g=>{
              const inGroup=rows.filter(r=>r.target===g);
              const chosen=inGroup.filter(r=>r.enabled).length;
              const bad=inGroup.filter(r=>r.invalid).length;
              return <button key={g} className="hd-item" aria-pressed={g===group} onClick={()=>{go(g);setDetail(true)}}>
                <span className="hd-item-title">{g}</span>
                <small>{chosen} / {inGroup.length} 篇{bad?` · 失效 ${bad}`:""}</small>
                <span className="vault-item-tags"><span className={"ui-tag "+(paths.includes(g)?"merge":"new")}>{paths.includes(g)?"合并已有":"新建项目"}</span></span>
              </button>;
            })}
          </nav>
          <article>
            <div className="hd-article-head">
              <button className="ui-btn sm ghost hd-back" onClick={()=>setDetail(false)}>← 返回分组</button>
              <b title={group}>{group||"未选择分组"}</b>
            </div>
            <div className="vault-row">
              <label className="ui-field"><span>目标项目（可改名或合并到已有项目）</span>
                <input className="ui-input" list="targets" value={rename} onChange={e=>name(e.target.value)} placeholder="上级/子项目"/>
              </label>
              <button className="ui-btn sm" onClick={move}>改名或合并</button>
              <datalist id="targets">{[...new Set([...paths,...groups])].map(s=><option key={s}>{s}</option>)}</datalist>
            </div>
            <div className="vault-row">
              <label className="ui-field vault-grow"><span>工作区（可选 · 不覆盖已有路径）</span>
                <input className="ui-input" value={rows.find(r=>r.target===group)?.workspace??""} placeholder="例如 D:\Work\项目目录" onChange={e=>set(rows.map(r=>r.target===group?{...r,workspace:e.target.value}:r))}/>
              </label>
            </div>
            <div className="vault-row">
              <label className="ui-field vault-grow"><span>筛选本组笔记</span>
                <input className="ui-input" value={q} onChange={e=>search(e.target.value)} placeholder="按路径筛选"/>
              </label>
              <button className="ui-btn sm" onClick={()=>set(rows.map(r=>visible.includes(r)?{...r,enabled:!all}:r))}>{all?"取消本组":"全选本组"}</button>
            </div>
            <div className="vault-scroll ui-scroll">
              {visible.map(r=><div key={r.path} className={"vault-note"+(r.enabled?" on":"")+(r.invalid?" invalid":"")}>
                <input type="checkbox" checked={r.enabled} disabled={r.invalid} onChange={()=>set(rows.map(x=>x===r?{...x,enabled:!x.enabled}:x))}/>
                <div className="vault-note-main">
                  <button className="ui-link source" title={r.path} onClick={()=>preview(r.path)}>{r.external?r.path:r.path.slice(root.length+1)}</button>
                  <div className="vault-note-tags">
                    {r.external&&<span className="ui-tag external">外部引用</span>}
                    {r.memory&&<span className="ui-tag memory">默认记忆</span>}
                    {r.invalid&&<span className="ui-tag invalid">路径已失效</span>}
                    {!r.enabled&&!r.invalid&&<span className="ui-tag skip">跳过</span>}
                    {r.enabled&&!r.memory&&!r.external&&<span className="ui-tag new">已选</span>}
                  </div>
                </div>
                <select className="ui-select" aria-label="归属" value={r.target} onChange={e=>set(rows.map(x=>x===r?{...x,target:e.target.value,memory:false,workspace:""}:x))}>{[...new Set([...groups,...paths])].map(t=><option key={t}>{t}</option>)}</select>
              </div>)}
              {!visible.length&&<div className="ui-empty">本组没有匹配的笔记</div>}
            </div>
          </article>
        </div>
        </>}
      </div>
      {rows.length>0&&!manual&&<div className="dlg-foot">
        <span>已选 {selected.length} / {rows.length} 篇 · 新增 {result?.added??0} 篇引用 · 重复路径自动跳过</span>
        <span className="spacer"/>
        <button className="ui-btn primary" disabled={busy||!selected.length||!result} onClick={()=>confirm(true)}>核对导入清单</button>
      </div>}
    </>}
  </dialog>
}
