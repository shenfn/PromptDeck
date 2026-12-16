import {useEffect,useRef,useState} from "react";
import {invoke} from "@tauri-apps/api/core";
import {changed,configure,entries,picture,prefs,update,type Clip} from "./inboxStore";
import {projectTree} from "./projectTree";
import type {Project} from "./types";
import "./handoff.css";
import "./inbox.css";

export default function Inbox({projects,close}:{projects:Project[];close:()=>void}){
  const ref=useRef<HTMLDialogElement>(null);
  const [items,list]=useState<Clip[]>([]);
  const [id,pick]=useState("");
  const [kind,tab]=useState("全部");
  const [project,scope]=useState("*");
  const [date,day]=useState("");
  const [q,search]=useState("");
  const [img,show]=useState({id:"",body:""});
  const [settings,setup]=useState(false);
  const [config,change]=useState(prefs);
  const [status,tell]=useState("");
  const [remove,ask]=useState(false);
  const [archive,select]=useState("");
  const [busy,working]=useState(false);
  const [detail,setDetail]=useState(false);
  const rows=projectTree(projects);
  const names=new Map(rows.map(r=>[r.project.id,r.path]));
  names.set("","未归类");
  for(const c of items)if(!names.has(c.project))names.set(c.project,"原项目已移除");
  const options=Array.from(names,([key,label])=><option key={key} value={key}>{label}</option>);
  const visible=items.filter(c=>(kind==="全部"||(kind==="收藏"?c.star:c.kind===kind))&&
    (project==="*"||project===c.project||rows.some(r=>r.project.id===c.project&&r.ancestors.includes(project)))&&
    (!date||new Date(c.time).toLocaleDateString("sv-SE")===date)&&c.body.toLowerCase().includes(q.trim().toLowerCase()));
  const item=visible.find(c=>c.id===id)??visible[0];
  const shot=item?.kind==="截图";
  const enabled=prefs().enabled;
  const png=img.id===item?.id?img.body:"";
  const countOf=(k:string)=>items.filter(c=>k==="全部"?true:k==="收藏"?c.star:c.kind===k).length;
  const titleOf=(c:Clip)=>c.kind==="截图"?"截图":(c.body.trim().split("\n")[0].replace(/^#+\s*/,"").slice(0,60)||"未命名记录");
  useEffect(()=>{
    const el=ref.current!;
    el.showModal();
    function refresh(){
      entries().then(all=>{list(all);pick(prev=>prev||all[0]?.id||"")}).catch(()=>tell("读取收件箱失败"));
    }
    refresh();window.addEventListener(changed,refresh);
    return ()=>{window.removeEventListener(changed,refresh);el.close()};
  },[]);
  useEffect(()=>{
    ask(false);select("");tell("");show({id:"",body:""});
    if(shot){
      let valid=true;
      picture(item.id).then(body=>{if(valid)show({id:item.id,body})}).catch(()=>tell("读取图片失败"));
      return ()=>{valid=false};
    }
  },[item?.id]);
  async function act(action:()=>Promise<unknown>,message=""){
    if(busy)return;
    working(true);
    try{await action();tell(message)}
    catch(e){tell("操作失败 "+String(e))}
    finally{working(false)}
  }
  async function save(){
    const title=titleOf(item);
    await invoke("save_record",{doc:{id:crypto.randomUUID(),kind:archive,project:item.project,
      name:names.get(item.project),body:item.body,title,time:Date.now()}});
    await update({...item,archive});select("");
  }
  const stateError=localStorage.getItem("inbox-error");
  return <dialog className="handoff inbox" ref={ref} onCancel={e=>{
    e.preventDefault();
    if(busy)return;
    if(!settings&&detail&&window.matchMedia("(max-width: 760px)").matches){setDetail(false);return}
    close();
  }}>
    <header className="dlg-head">
      <div className="dlg-title">
        <strong>收件箱</strong>
        <span className={"cap-state"+(enabled?" on":"")}>{enabled?"● 记录中":"○ 记录已暂停"}</span>
        <small className={stateError||/失败/.test(status)?"error":""}>{status||stateError||"本地保存 · 按当前项目归类"}</small>
      </div>
      <div className="dlg-actions">
        <button className="ui-btn sm" disabled={busy} onClick={()=>enabled?act(()=>configure({...prefs(),enabled:false}),"已暂停记录"): (change({...prefs(),enabled:true}),setup(true))}>{enabled?"暂停记录":"开启记录"}</button>
        <button className="ui-btn sm" onClick={()=>{change(prefs());setup(!settings);tell("")}}>{settings?"返回列表":"设置"}</button>
        <button className="ui-btn sm ghost" onClick={close}>关闭</button>
      </div>
    </header>
    {settings?<div className="inbox-settings ui-scroll">
      <label className="inline"><input type="checkbox" checked={config.enabled} onChange={e=>change({...config,enabled:e.target.checked})}/> 自动保存之后复制的文字、网址和截图</label>
      <p>按复制时的当前项目归类，保存在本机。开启后重启仍生效。过滤可能遗漏密码和截图中的敏感信息，处理私密内容前请暂停。</p>
      <label>排除应用 · 可执行文件名，用逗号分隔
        <input className="ui-input" value={config.skip} onChange={e=>change({...config,skip:e.target.value})}/>
      </label>
      <section>普通历史保留<select className="ui-select" value={config.days} onChange={e=>change({...config,days:Number(e.target.value)})}>
        {[1,3,7,14,30].map(n=><option key={n} value={n}>{n} 天</option>)}
      </select><small>收藏不自动清理。缩短期限会清除过期历史。</small></section>
      <div className="inbox-settings-foot">
        <button className="ui-btn primary" disabled={busy} onClick={()=>act(async()=>{await configure(config);setup(false)},"设置已保存")}>保存设置</button>
      </div>
    </div>:<>
      <div className="dlg-body">
        <section className="hd-types">
          {["全部","文字","链接","截图","收藏"].map(k=><button key={k} className="ui-chip" aria-pressed={kind===k} onClick={()=>{tab(k);pick("");search("");setDetail(false)}}>{k}<span className="hd-count">{countOf(k)}</span></button>)}
        </section>
        <section className="hd-filters">
          <label className="ui-field"><span>项目</span>
            <select className="ui-select" aria-label="项目范围" value={project} onChange={e=>{scope(e.target.value);setDetail(false)}}><option value="*">所有项目</option>{options}</select>
          </label>
          <label className="ui-field"><span>日期</span>
            <input className="ui-input" type="date" value={date} onChange={e=>{day(e.target.value);setDetail(false)}}/>
          </label>
          <label className="ui-field hd-grow"><span>关键字</span>
            <input className="ui-input" type="search" value={q} placeholder="搜索文字和链接" onChange={e=>{search(e.target.value);setDetail(false)}}/>
          </label>
        </section>
        <div className={"hd-grid"+(detail?" show-detail":"")}>
          <nav className="ui-scroll">
            {visible.map(c=><button key={c.id} className="hd-item" aria-pressed={c.id===item?.id} onClick={()=>{pick(c.id);setDetail(true)}}>
              <span className="hd-item-title">{c.star?"★ ":""}{titleOf(c)}</span>
              <small>{new Date(c.time).toLocaleString("zh-CN",{hour12:false})} · {names.get(c.project)}</small>
            </button>)}
            {!visible.length&&<div className="ui-empty">{items.length?"没有匹配的记录":enabled?"复制文字、网址或截一张图后，记录会出现在这里。":"点击「开启记录」选择保留时间和排除应用。"}</div>}
          </nav>
          {item?<article>
            <div className="hd-article-head">
              <button className="ui-btn sm ghost hd-back" onClick={()=>setDetail(false)}>← 返回列表</button>
              <b title={titleOf(item)}>{titleOf(item)}</b>
              <span className="ui-tag">{item.kind}</span>
              {item.archive&&<span className="ui-tag memory">已存为{item.archive}</span>}
            </div>
            <div className="inbox-meta">
              <label className="ui-field"><span>归属项目</span>
                <select className="ui-select" aria-label="更改归属" value={item.project} onChange={e=>act(()=>update({...item,project:e.target.value}),"已更改归属")}>{options}</select>
              </label>
              <button className="ui-btn sm" onClick={()=>act(()=>update({...item,star:!item.star}),item.star?"已取消收藏":"已收藏")}>{item.star?"取消收藏":"☆ 收藏"}</button>
            </div>
            {shot?<div className="shot">{png&&<img alt="截图预览" src={"data:image/png;base64,"+png}/>}</div>:<pre className="hd-raw ui-scroll" key={item.id}>{item.body}</pre>}
            {remove?<section className="hd-actions">
              <span className="hd-confirm">删除本条历史？</span>
              <button className="ui-btn sm" onClick={()=>ask(false)}>取消</button>
              <button className="ui-btn sm danger" disabled={busy} onClick={()=>act(()=>update(item,true),"已删除本条记录")}>确认删除</button>
            </section>:archive?<section className="hd-actions">
              <select className="ui-select" value={archive} onChange={e=>select(e.target.value)}>{["短期记忆","长期记忆","交接","链接"].map(k=><option key={k}>{k}</option>)}</select>
              <button className="ui-btn sm" onClick={()=>select("")}>取消</button>
              <button className="ui-btn primary sm" disabled={busy} onClick={()=>act(save,"已保存副本到项目资料")}>保存副本</button>
            </section>:<section className="hd-actions">
              <button className="ui-btn primary sm" disabled={busy||(shot&&!png)} onClick={()=>act(()=>invoke("inbox_copy",{body:shot?png:item.body,picture:shot}),"已复制"+item.kind)}>复制{item.kind}</button>
              {!shot&&<button className="ui-btn sm" onClick={()=>{pick(item.id);select(item.kind==="链接"?"链接":"短期记忆")}}>归档到项目资料</button>}
              <button className="ui-btn sm ghost danger" onClick={()=>{pick(item.id);ask(true)}}>删除</button>
            </section>}
          </article>:<p className="ui-empty hd-none">左侧选择一条记录查看</p>}
        </div>
      </div>
    </>}
  </dialog>
}
