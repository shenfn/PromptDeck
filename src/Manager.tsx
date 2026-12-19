import Ridge from "./Ridge";
import Workbench from "./Workbench";
import Vault,{Notes} from "./Vault";
import Inbox from "./Inbox";
import Composer from "./Composer";
import {projectTree} from "./projectTree";
import {WHEEL_HOTKEY_LABEL} from "./hotkey";
import Handoff from "./Handoff";
import { useRef, useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open, save } from "@tauri-apps/plugin-dialog";
import { getCurrentWindow } from "@tauri-apps/api/window";
import type { Draft, Prefs, Project, Prompt, RenderCtx, WheelFunction } from "./types";
import { EMPTY_DRAFT, toDraft } from "./types";
import { fetchCtx, renderTemplate } from "./render";
import {
  DEFAULT_DIRECTIONS,
  WHEEL_FUNCTIONS,
  directionsOf,
  pinnedProjectsOf,
  togglePinned,
  loadPrefs,
  savePrefs,
  onPrefsChanged,
} from "./prefsStore";

const DIRECTION_LABELS = ["上", "右上", "右", "右下", "下", "左下", "左", "左上"];

const SHORTCUTS = [
  "",
  "F1",
  "F2",
  "F3",
  "F4",
  "F5",
  "F6",
  "F7",
  "F8",
  "F9",
  "F10",
  "F11",
  "F12",
];

type Page = "workbench" | "home" | "prompts" | "projects" | "io" | "prefs";
const ALL_CATS = "全部";

export default function Manager() {
  const [vault,setVault]=useState(false);
  const [notes,setNotes]=useState<Project|null>(null);
  const [inbox,showInbox]=useState(false);
  const [compose,setCompose]=useState<string|null>(null);
  const [handoff,setHandoff]=useState<"browse"|"quick"|null>(null);
  const [page, setPage] = useState<Page>("workbench");
  const [prefs, setPrefs] = useState<Prefs>({});
  const [focusSection, setFocusSection] = useState<{ name: string; key: number } | null>(null);
  const navSeq = useRef(0);
  const [prompts, setPrompts] = useState<Prompt[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [ctx, setCtx] = useState<RenderCtx | null>(null);
  const [draft, setDraft] = useState<Draft>(EMPTY_DRAFT);
  const [isNew, setIsNew] = useState(true);
  const [filter, setFilter] = useState("");
  const [cat, pickCat] = useState(ALL_CATS);
  const [message, setMessage] = useState("");
  const [dirty, setDirty] = useState(false);
  const [loadError, setLoadError] = useState("");

  const changed=useRef(false);
  const ridgeApi=useRef<(title:string)=>void>(()=>{});
  const [view,browse]=useState("");
  const [query,findProject]=useState("");
  const [scope,setScope]=useState("*");
  const [confirmId,askDelete]=useState("");
  const rows=projectTree(projects);
  const selected=projects.find(p=>p.id===view)??projects.find(p=>p.id===ctx?.activeProjectId)??projects[0];
  const browsingOther=!!selected&&!!ctx?.activeProjectId&&selected.id!==ctx.activeProjectId;
  const mark=()=>{changed.current=true;setMessage("未保存")};
  const reload = async () => {
    try {
      const [pl, pr, c] = await Promise.all([
        invoke<Prompt[]>("list_prompts"),
        invoke<Project[]>("load_projects"),
        fetchCtx(),
      ]);
      setPrompts(pl);
      if(!changed.current)setProjects(pr);
      setCtx(c);
      setLoadError("");
      return pl;
    } catch (e) {
      // 读不到数据时不能显示成空列表，否则会让人误以为档案丢了
      setLoadError(String(e));
      return prompts;
    }
  };

  // 轮盘指向管理中心某个页面时的跳转（来自 manager_nav 命令的 manager-nav 事件）
  function applyNav(payload: { page?: string; section?: string | null } | null | undefined) {
    if (!payload || !payload.page) return;
    const p = payload.page;
    if (p === "composer") {
      void (async () => {
        try {
          const [list, c] = await Promise.all([
            invoke<Project[]>("load_projects"),
            fetchCtx(),
          ]);
          setProjects(list);
          setCtx(c);
          setCompose(c.activeProjectId || list[0]?.id || "");
        } catch (e) {
          setMessage("打开接手项目失败：" + String(e));
        }
      })();
      return;
    }
    if (p === "handoff") {
      setPage("workbench");
      setScope("*");
      setHandoff("quick");
      return;
    }
    if (p === "home") {
      setPage("home");
      if (payload.section) browse(payload.section);
      return;
    }
    if (p === "workbench") {
      setPage("workbench");
      if (payload.section === "todo") setFocusSection({ name: "todo", key: ++navSeq.current });
      return;
    }
    if (p === "prompts" || p === "projects" || p === "io" || p === "prefs") setPage(p);
  }

  useEffect(() => {
    reload().then((list) => {
      if (list.length) {
        setDraft(toDraft(list[0]));
        setIsNew(false);
      }
    });
    loadPrefs().then(setPrefs);
    const un = getCurrentWindow().onFocusChanged(({ payload }) => {
      if (payload) reload();
    });
    const active=getCurrentWindow().listen("active-project-changed",()=>fetchCtx().then(setCtx));
    const navOff = getCurrentWindow().listen<{ page?: string; section?: string | null }>(
      "manager-nav",
      ({ payload }) => applyNav(payload),
    );
    invoke<{ page?: string; section?: string | null } | null>("nav_take")
      .then((p) => {
        if (p) applyNav(p);
      })
      .catch(() => {});
    const prefsOff = onPrefsChanged((p) => setPrefs(p ?? {}));
    return () => {
      active.then(f=>f());
      un.then((f) => f());
      navOff.then((f) => f());
      prefsOff();
    };
  }, []);

  const categories = useMemo(
    () => Array.from(new Set(prompts.map((p) => p.category))).sort(),
    [prompts],
  );

  const filteredPrompts = useMemo(() => {
    const q = filter.trim().toLowerCase();
    return prompts.filter((p) => {
      if (cat !== ALL_CATS && p.category !== cat) return false;
      if (!q) return true;
      return (p.title + " " + p.tags.join(" ") + " " + p.category).toLowerCase().includes(q);
    });
  }, [prompts, filter, cat]);

  const selectPrompt = (p: Prompt) => {
    setDraft(toDraft(p));
    setIsNew(false);
    setDirty(false);
    setMessage("");
  };

  const newPrompt = () => {
    setDraft(EMPTY_DRAFT);
    setIsNew(true);
    setDirty(false);
    setMessage("");
    setPage("prompts");
  };

  const upd = (patch: Partial<Draft>) => {
    setDraft((d) => ({ ...d, ...patch }));
    setDirty(true);
  };

  const savePrompt = async () => {
    if (!draft.title.trim()) {
      setMessage("保存失败：标题不能为空");
      return;
    }
    const input = {
      id: draft.id,
      file: draft.file,
      title: draft.title,
      category: draft.category,
      tags: draft.tagsText
        .split(/[,，]/)
        .map((s) => s.trim())
        .filter(Boolean),
      pinned: draft.pinned,
      order: Number(draft.order) || 999,
      shortcut: draft.shortcut,
      body: draft.body,
    };
    try {
      const saved = await invoke<Prompt>("save_prompt", { input });
      await reload();
      setDraft(toDraft(saved));
      setIsNew(false);
      setDirty(false);
      setMessage(`已保存 → ${saved.file}`);
    } catch (e) {
      setMessage("保存失败：" + String(e));
    }
  };

  const deletePrompt = async () => {
    if (!draft.id || isNew) return;
    if (!window.confirm(`确定删除「${draft.title}」？\n会删除对应 .md 文件，不可恢复。`)) return;
    try {
      await invoke("delete_prompt", { id: draft.id });
      const list = await reload();
      if (list.length) {
        selectPrompt(list[0]);
      } else {
        setDraft(EMPTY_DRAFT);
        setIsNew(true);
      }
      setMessage("已删除");
    } catch (e) {
      setMessage("删除失败：" + String(e));
    }
  };

  const updProj = (i: number, fn: (p: Project) => Project) => {
    mark();
    setProjects((ps) => ps.map((p, j) => (j === i ? fn(p) : p)));
  };

  const addProject = (parentId="") => {
    const id=crypto.randomUUID();mark();browse(id);findProject("");askDelete("");
    setProjects((ps) => [
      ...ps,
      {
        id,parentId,
        name: "新项目",
        paths: {
          windows: { workspace: "", contextPaths: [] },
          macos: { workspace: "", contextPaths: [] },
        },
      },
    ]);
  };

  const removeProject = (p:Project) => {
    if(confirmId!==p.id){askDelete(p.id);return}
    mark();askDelete("");browse(p.parentId??"");
    setProjects(ps=>ps.filter(item=>item.id!==p.id));
  };
  async function activate(id:string){
    try {
      await invoke("set_active_project",{id});
      setCtx(await fetchCtx()); setMessage("已切换当前项目");
    }catch(e){setMessage(String(e))}
  }

  // ---------- 偏好设置（轮盘布局与固定项目） ----------
  async function persistPrefs(patch: Prefs) {
    try {
      const merged = await savePrefs(patch);
      setPrefs(merged);
      setMessage("偏好设置已保存");
    } catch (e) {
      setMessage("保存失败：" + String(e));
    }
  }

  async function setDirection(i: number, fn: WheelFunction) {
    const dirs = directionsOf(prefs);
    const next = [...dirs];
    const dup = next.indexOf(fn);
    // 同一个功能不重复占两个方向：和原来占用它的方向互换
    if (dup >= 0 && dup !== i) next[dup] = next[i];
    next[i] = fn;
    await persistPrefs({ ...prefs, wheel: { ...prefs.wheel, directions: next } });
  }

  async function togglePin(id: string) {
    const next = togglePinned(pinnedProjectsOf(prefs), id);
    await persistPrefs({ ...prefs, wheel: { ...prefs.wheel, pinnedProjects: next } });
  }

  async function resetWheel() {
    await persistPrefs({
      ...prefs,
      wheel: { ...prefs.wheel, directions: [...DEFAULT_DIRECTIONS], pinnedProjects: [] },
    });
  }

  const saveProjects = async () => {
    try {
      const snapshot=projects.map(p=>({...p,name:p.name.trim(),paths:{
        windows:{...p.paths.windows,contextPaths:p.paths.windows.contextPaths.map(x=>x.trim()).filter(Boolean)},
        macos:{...p.paths.macos,contextPaths:p.paths.macos.contextPaths.map(x=>x.trim()).filter(Boolean)}
      }}));
      await invoke("save_projects", { projects:snapshot });
      changed.current=false;
      await reload();
      setMessage("项目档案已保存");
    } catch (e) {
      setMessage("保存失败：" + String(e));
    }
  };

  const undoProjects = async () => {
    const saved=await invoke<Project[]>("load_projects");
    changed.current=false;setProjects(saved);askDelete("");setMessage("已撤销未保存的改动");
  };

  const exportJson = async () => {
    const path = await save({
      defaultPath: "promptdeck-export.json",
      filters: [{ name: "JSON", extensions: ["json"] }],
    });
    if (!path) return;
    try {
      setMessage(await invoke<string>("export_json", { path }));
    } catch (e) {
      setMessage("导出失败：" + String(e));
    }
  };

  const importJson = async () => {
    const path = await open({
      multiple: false,
      filters: [{ name: "JSON", extensions: ["json"] }],
    });
    if (!path || Array.isArray(path)) return;
    try {
      setMessage(await invoke<string>("import_json", { path }));
      await reload();
    } catch (e) {
      setMessage("导入失败：" + String(e));
    }
  };

  const exportMd = async () => {
    const dir = await open({ directory: true, multiple: false });
    if (!dir || Array.isArray(dir)) return;
    try {
      setMessage(await invoke<string>("export_markdown", { dir }));
    } catch (e) {
      setMessage("导出失败：" + String(e));
    }
  };

  const importMd = async () => {
    const dir = await open({ directory: true, multiple: false });
    if (!dir || Array.isArray(dir)) return;
    try {
      setMessage(await invoke<string>("import_markdown", { dir }));
      await reload();
    } catch (e) {
      setMessage("导入失败：" + String(e));
    }
  };

  const preview = ctx ? renderTemplate(draft.body, ctx, {}) : null;
  const nav=(next:Page)=>{setPage(next);setMessage("")};
  const dirtyNow=(page==="projects"&&changed.current)||(page==="prompts"&&dirty);
  const saveText=dirtyNow?"● 未保存修改":message||"已保存";
  const platform: "windows"|"macos" = navigator.platform.startsWith("Mac")?"macos":"windows";
  const otherPlatform = platform==="windows"?"macos":"windows";
  const platformLabel=(p:"windows"|"macos")=>p==="windows"?"Windows":"macOS";

  function platformFields(pr:Project,i:number,plat:"windows"|"macos"){
    return <div className="plat">
      <div className="plat-name">{platformLabel(plat)}</div>
      <label className="fld">
        <span>{"工作区路径（{{workspace}}）"}</span>
        <input
          value={pr.paths[plat].workspace}
          title={pr.paths[plat].workspace}
          onChange={(e) =>
            updProj(i, (p) => ({
              ...p,
              paths: {
                ...p.paths,
                [plat]: { ...p.paths[plat], workspace: e.target.value },
              },
            }))
          }
        />
      </label>
      <label className="fld">
        <span>上下文路径（每行一个）</span>
        <textarea
          rows={3}
          value={pr.paths[plat].contextPaths.join("\n")}
          onChange={(e) =>
            updProj(i, (p) => ({
              ...p,
              paths: {
                ...p.paths,
                [plat]: {
                  ...p.paths[plat],
                  contextPaths: e.target.value.split("\n"),
                },
              },
            }))
          }
          spellCheck={false}
        />
      </label>
    </div>;
  }

  return (
    <div className="mgr">
      {vault&&<Vault projects={projects} unsaved={changed.current} close={()=>setVault(false)} done={async()=>{await reload();setPage("home")}}/>}
      {notes&&<Notes project={notes} close={()=>setNotes(null)}/>}
      {inbox && <Inbox projects={projects} close={()=>showInbox(false)}/>}
      {compose!==null && <Composer initial={compose} projects={projects} prompts={prompts} close={()=>setCompose(null)}/>}
      {handoff && <Handoff initial={scope} projects={projects} quick={handoff==="quick"} close={()=>setHandoff(null)}/>}

      <header className="shell-head">
        <div className="shell-brand">PromptDeck</div>
        <nav className="shell-nav" aria-label="管理中心导航">
          <button className={page==="workbench"?"active":""} onClick={()=>nav("workbench")}>工作台</button>
          <button className={page==="home"?"active":""} onClick={()=>nav("home")}>项目主页</button>
          <button className={page==="prompts"?"active":""} onClick={()=>nav("prompts")}>指令</button>
          <button className={page==="projects"?"active":""} onClick={()=>nav("projects")}>项目设置</button>
          <button className={page==="io"?"active":""} onClick={()=>nav("io")}>导入导出</button>
          <button className={page==="prefs"?"active":""} onClick={()=>nav("prefs")}>设置</button>
        </nav>
        <div className="shell-context">
          <span className="ctx-pill" title={ctx?.project?.name??"未选择项目"}><b>当前</b>{ctx?.project?.name??"未选择"}</span>
          {browsingOther&&<>
            <span className="ctx-browse" title={selected?.name}>浏览 {selected?.name}</span>
            <button className="ui-btn sm ghost" onClick={()=>browse(ctx?.activeProjectId??"")}>回到当前</button>
          </>}
          <span className={"ctx-save"+(dirtyNow?" is-dirty":message&&!dirtyNow?" is-ok":"")} title={saveText}>{saveText}</span>
        </div>
        <div className="shell-actions">
          {page==="home"&&<>
            <button className="ui-btn sm" onClick={()=>ridgeApi.current("全部项目")}>全部项目</button>
            <button className="ui-btn sm" onClick={()=>ridgeApi.current("搜索资料")}>搜索资料 /</button>
          </>}
          {page==="workbench"&&<button className="ui-btn sm" onClick={()=>invoke("open_note",{tray:false})}>随手记浮窗</button>}
          <button className="ui-btn sm" onClick={()=>showInbox(true)}>收件箱</button>
        </div>
      </header>

      {loadError&&<div className="shell-alert ui-notice error">读取项目和指令失败：{loadError}<button className="ui-btn sm" onClick={()=>void reload()}>重试</button></div>}

      {page==="home"?<Ridge api={ridgeApi} projects={projects} active={ctx?.activeProjectId} current={selected}
        browse={browse} activate={activate} compose={setCompose} settings={()=>nav("projects")}
        commands={()=>nav("prompts")} inbox={()=>showInbox(true)} vault={()=>setVault(true)}
        records={id=>{setScope(id);setHandoff("browse")}}/>:page==="workbench"?<Workbench
        projects={projects}
        activeProject={ctx?.activeProjectId}
        onOpenNoteWindow={(noteId)=>invoke("open_note",{noteId:noteId??null,tray:false})}
        onOpenHandoff={()=>invoke("open_peek",{mode:"handoff"})}
        onBrowseProject={(id)=>{setPage("home");browse(id);}}
        onActivateProject={activate}
        onOpenManagerSettings={()=>nav("projects")}
        focusSection={focusSection}
      />:<>
      <div className="shell-body">
      <aside className="mgr-side">
        {page === "prompts" && (
          <>
            <div className="side-title">指令库 · {prompts.length} 条</div>
            <button className="ui-btn primary mgr-new" onClick={newPrompt}>
              ＋ 新建指令
            </button>
            <input
              className="mgr-search"
              placeholder="筛选指令标题、标签或分类…"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
            />
            {categories.length>0&&<div className="cat-row">
              {[ALL_CATS,...categories].map(c=><button key={c} className="ui-chip" aria-pressed={cat===c} onClick={()=>pickCat(c)}>{c}</button>)}
            </div>}
            <div className="mgr-list ui-scroll">
              {filteredPrompts.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  className={"mgr-item" + (!isNew && draft.id === p.id ? " active" : "")}
                  onClick={() => selectPrompt(p)}
                >
                  <span className="mgr-item-title">{p.title}</span>
                  <span className="mgr-item-cat">{p.category}</span>
                </button>
              ))}
              {filteredPrompts.length === 0 && <div className="empty">没有匹配的指令</div>}
            </div>
          </>
        )}
        {page==="projects" && <>
          <div className="side-title">项目树 · {projects.length} 个</div>
          <button className="ui-btn primary mgr-new" onClick={()=>addProject()}>＋ 新建项目</button>
          <input className="tree-search" placeholder="查找项目或上级名称" value={query} onChange={e=>findProject(e.target.value)}/>
          <nav className="tree-nav ui-scroll">
            {rows.filter(r=>r.path.toLowerCase().includes(query.trim().toLowerCase())).map(({project:p,ancestors,path})=>
              <button key={p.id} type="button" title={path} aria-pressed={selected?.id===p.id}
                style={{paddingLeft:10+Math.min(ancestors.length,6)*14}}
                onClick={()=>{browse(p.id);askDelete("")}}>
                <span>{ancestors.length?"└ ":""}{p.name||"未命名"}</span>
                {ctx?.activeProjectId===p.id&&<small>当前</small>}
              </button>)}
            {rows.length===0&&<div className="ui-empty">还没有项目。点击上方「新建项目」添加。</div>}
          </nav>
          <div className="mgr-side-note">点击项目只浏览档案，不会切换当前项目。设为当前后，轮盘和快捷指令才会使用它。</div>
        </>}
        {page === "io" && (
          <>
            <div className="side-title">导入导出</div>
            <div className="mgr-side-note">这里只迁移指令与项目档案。收件箱记录、交接与资料记录、Obsidian 笔记原文和本机设置需要单独备份。</div>
          </>
        )}
        {page === "prefs" && (
          <>
            <div className="side-title">轮盘与偏好</div>
            <div className="mgr-side-note">改动立即生效并持久保存，重启后仍有效。{WHEEL_HOTKEY_LABEL} 展开的轮盘会立即使用新布局。</div>
            <div className="mgr-side-note">固定项目优先出现在轮盘外圈，余位由最近切换过的项目补上。</div>
          </>
        )}
        <div className="side-quick">
          <div className="side-title">快捷入口</div>
          <button className="ui-btn sm ghost" disabled={false} onClick={()=>{setScope(selected?.id??"*");setHandoff("browse")}}>交接与资料</button>
          <button className="ui-btn sm ghost" onClick={()=>setVault(true)}>Obsidian 初始化</button>
        </div>
      </aside>

      <main className="mgr-main">
        {page === "prompts" && (
          <div className="editor ui-scroll">
            <div className="editor-head">
              <span className="editor-title">{isNew ? "新建指令" : "编辑指令"}</span>
              {dirty&&<span className="ui-tag memory">未保存</span>}
              <span className="spacer" />
              {message && <span className={"msg"+(/失败/.test(message)?" is-error":"")}>{message}</span>}
              {!isNew && (
                <button className="ui-btn ghost danger sm" onClick={deletePrompt}>
                  删除
                </button>
              )}
              <button className="ui-btn primary" disabled={!dirty && !isNew} onClick={savePrompt}>
                保存指令
              </button>
            </div>

            <div className="form-grid">
              <label className="fld">
                <span>标题</span>
                <input value={draft.title} onChange={(e) => upd({ title: e.target.value })} />
              </label>
              <label className="fld">
                <span>分类</span>
                <input
                  list="pd-cats"
                  value={draft.category}
                  onChange={(e) => upd({ category: e.target.value })}
                />
                <datalist id="pd-cats">
                  {categories.map((c) => (
                    <option key={c} value={c} />
                  ))}
                </datalist>
              </label>
              <label className="fld">
                <span>标签（逗号分隔）</span>
                <input value={draft.tagsText} onChange={(e) => upd({ tagsText: e.target.value })} />
              </label>
              <label className="fld">
                <span>面板快捷键</span>
                <select
                  value={draft.shortcut}
                  onChange={(e) => upd({ shortcut: e.target.value })}
                >
                  {SHORTCUTS.map((s) => (
                    <option key={s} value={s}>
                      {s || "无"}
                    </option>
                  ))}
                </select>
              </label>
              <label className="fld fld-narrow">
                <span>排序</span>
                <input value={draft.order} onChange={(e) => upd({ order: e.target.value })} />
              </label>
              <label className="fld-check">
                <input
                  type="checkbox"
                  checked={draft.pinned}
                  onChange={(e) => upd({ pinned: e.target.checked })}
                />
                <span>置顶</span>
              </label>
            </div>

            <label className="fld fld-body">
              <span>
                {"正文（变量：{{workspace}} {{project}} {{context}} {{clipboard}} {{date}} {{input:标签}}）"}
              </span>
              <textarea
                value={draft.body}
                onChange={(e) => upd({ body: e.target.value })}
                spellCheck={false}
              />
            </label>

            <div className="fld fld-preview">
              <span>实时预览（当前项目：{ctx?.project?.name ?? "未选择"}）</span>
              {preview && preview.missing.length > 0 && (
                <div className="ui-notice warn">
                  缺少变量：{preview.missing.map((m) => `{{${m}}}`).join(" ")}
                </div>
              )}
              {preview && preview.pending.length > 0 && (
                <div className="ui-notice">执行时会弹表单填写：{preview.pending.join("、")}</div>
              )}
              <pre className="preview-box ui-scroll">{preview?.text ?? ""}</pre>
            </div>
          </div>
        )}

        {page === "projects" && (
          <div className="editor ui-scroll">
            <div className="editor-head">
              <span className="editor-title">项目档案</span>
              {browsingOther&&<span className="ui-tag merge">正在浏览 · {selected?.name}</span>}
              {ctx?.activeProjectId===selected?.id&&selected&&<span className="ui-tag current">当前项目</span>}
              <span className="spacer" />
              {message && <span className={"msg"+(/失败/.test(message)?" is-error":"")}>{message}</span>}
              <div className="head-actions">
                {changed.current&&<button className="ui-btn" onClick={undoProjects}>撤销改动</button>}
                <button className="ui-btn primary" disabled={!changed.current} onClick={saveProjects}>
                  保存项目档案
                </button>
              </div>
            </div>
            <div className="proj-list">
              {projects.map((pr, i) => pr.id===selected?.id && (
                <div className="proj-card" key={pr.id}>
                  <div className="tree-path">{rows.find(r=>r.project.id===pr.id)?.path}</div>
                  <div className="proj-head">
                    <label className="fld">
                      <span>项目名称</span>
                      <input
                        value={pr.name}
                        onChange={(e) =>
                          updProj(i, (p) => ({ ...p, name: e.target.value }))
                        }
                      />
                    </label>
                    <label className="fld">
                      <span>上级项目</span>
                      <select value={pr.parentId??""} onChange={e=>updProj(i,p=>({...p,parentId:e.target.value}))}>
                        <option value="">顶层</option>
                        {rows.filter(r=>r.project.id!==pr.id&&!r.ancestors.includes(pr.id))
                          .map(r=><option key={r.project.id} value={r.project.id}>{r.path}</option>)}
                      </select>
                    </label>
                  </div>

                  <div className="action-group">
                    <div className="group-label">常用操作</div>
                    <div className="tree-actions">
                      {!!pr.notes?.length&&<button className="ui-btn" onClick={()=>setNotes(pr)}>笔记 · {pr.notes.length}</button>}
                      <button className="ui-btn primary" disabled={changed.current} onClick={()=>setCompose(pr.id)}>接手项目</button>
                      <button className="ui-btn" disabled={changed.current} onClick={()=>{setScope(pr.id);setHandoff("browse")}}>项目资料</button>
                      <button className="ui-btn" onClick={()=>void togglePin(pr.id)}>{pinnedProjectsOf(prefs).includes(pr.id)?"取消固定轮盘":"固定到轮盘"}</button>
                      {ctx?.activeProjectId===pr.id?<span className="badge">当前项目</span>:
                        <button className="ui-btn" disabled={changed.current} onClick={()=>activate(pr.id)}>设为当前</button>}
                    </div>
                  </div>

                  <div className="action-group">
                    <div className="group-label">项目结构</div>
                    <div className="tree-actions">
                      <button className="ui-btn" onClick={()=>addProject(pr.id)}>＋ 新建子项目</button>
                    </div>
                  </div>

                  <div className="action-group">
                    <div className="group-label">本机路径（{platformLabel(platform)}）</div>
                    {platformFields(pr,i,platform)}
                    <details className="plat-more">
                      <summary>另一系统路径（{platformLabel(otherPlatform)}）</summary>
                      {platformFields(pr,i,otherPlatform)}
                    </details>
                  </div>

                  {ctx?.activeProjectId!==pr.id && !projects.some(p=>p.parentId===pr.id) ? (
                    <div className="danger-zone">
                      <span>删除档案只影响 PromptDeck 配置，不会删除磁盘上的文件。</span>
                      <button className="ui-btn danger sm" onClick={()=>removeProject(pr)}>{confirmId===pr.id?"确认移除档案":"删除项目"}</button>
                    </div>
                  ) : (
                    <div className="danger-zone">
                      <span>{ctx?.activeProjectId===pr.id?"当前项目不可删除，请先把其他项目设为当前。":"包含子项目的上级项目不可删除，请先移除或调整子项目。"}</span>
                    </div>
                  )}
                </div>
              ))}
              {projects.length === 0 && <div className="ui-empty">还没有项目。在左侧点击「新建项目」添加第一个项目。</div>}
              {projects.length>0&&!selected&&<div className="ui-empty">在左侧项目树中选择一个项目查看或编辑档案。</div>}
            </div>
          </div>
        )}

        {page === "prefs" && (
          <div className="editor ui-scroll">
            <div className="editor-head">
              <span className="editor-title">偏好设置</span>
              <span className="spacer" />
              {message && <span className={"msg"+(/失败/.test(message)?" is-error":"")}>{message}</span>}
              <button className="ui-btn sm" onClick={()=>void resetWheel()}>恢复默认轮盘</button>
            </div>
            <div className="prefs-card">
              <div className="prefs-head">
                <h3>轮盘八向布局</h3>
                <p>选择每个方向对应的功能。同一个功能不会重复占两个方向，选已占用的会自动互换。</p>
              </div>
              <div className="prefs-dirs">
                {DIRECTION_LABELS.map((label, i) => {
                  const fn = directionsOf(prefs)[i];
                  const hint = WHEEL_FUNCTIONS.find((f) => f.id === fn)?.hint ?? "";
                  return (
                    <label key={i} className="prefs-dir">
                      <span className="prefs-dir-name">{label}</span>
                      <select className="ui-select" value={fn} onChange={(e)=>void setDirection(i, e.target.value as WheelFunction)}>
                        {WHEEL_FUNCTIONS.map((f) => <option key={f.id} value={f.id}>{f.label}</option>)}
                      </select>
                      <small>{hint}</small>
                    </label>
                  );
                })}
              </div>
            </div>
            <div className="prefs-card">
              <div className="prefs-head">
                <h3>固定到轮盘外圈</h3>
                <p>最多优先展示 6 个：固定项目优先，余位自动补上最近切换过的项目；外圈正中的「全部项目」可按分类和关键字搜索全部项目。</p>
              </div>
              {projects.length === 0 ? (
                <div className="ui-empty">还没有项目档案，请先到「项目设置」创建项目。</div>
              ) : (
                <div className="prefs-pins">
                  {rows.map(({ project: p, path }) => {
                    const on = pinnedProjectsOf(prefs).includes(p.id);
                    return (
                      <button key={p.id} type="button" className={"prefs-pin"+(on?" on":"")} title={path} onClick={()=>void togglePin(p.id)}>
                        <span>{on ? "★ " : "☆ "}{p.name}</span>
                        <small>{path}</small>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        )}

        {page === "io" && (
          <div className="editor ui-scroll">
            <div className="editor-head">
              <span className="editor-title">导入导出</span>
            </div>
            {message && <div className={"msg msg-block"+(/失败/.test(message)?" is-error":"")}>{message}</div>}
            <div className="io-grid">
              <div className="io-card">
                <h3>JSON 备份</h3>
                <p>适合在电脑之间备份或迁移指令和项目档案。</p>
                <div className="io-scope">
                  包含：
                  <ul>
                    <li>全部快捷指令（含正文、标签、分类、快捷键）</li>
                    <li>全部项目档案（名称、层级、工作区与上下文路径、关联笔记）</li>
                  </ul>
                  不包含：收件箱记录、交接与资料记录、Obsidian 笔记原文、应用设置与使用统计。
                </div>
                <div className="io-btns">
                  <button className="ui-btn primary" onClick={exportJson}>
                    导出 JSON…
                  </button>
                  <button className="ui-btn" onClick={importJson}>导入 JSON…</button>
                </div>
              </div>
              <div className="io-card">
                <h3>Markdown 目录</h3>
                <p>导出后是普通 .md 文件 + projects.json，可用 VS Code / Obsidian 直接修改。</p>
                <div className="io-scope">
                  包含：全部指令 .md 文件和项目档案 projects.json。
                  不包含：收件箱记录、交接与资料记录和笔记原文。
                </div>
                <div className="io-btns">
                  <button className="ui-btn primary" onClick={exportMd}>
                    导出到目录…
                  </button>
                  <button className="ui-btn" onClick={importMd}>从目录导入…</button>
                </div>
              </div>
            </div>
            <div className="io-note ui-notice">
              <div>数据目录（共享资产）：<code>{ctx?.sharedDir ?? "读取中…"}</code></div>
              <div>设备配置目录：<code>%APPDATA%\PromptDeck\</code>（settings.json / stats.json / app.log）</div>
              <div>交接与资料记录保存在数据目录的 <code>records\</code> 中；收件箱记录保存在本机应用存储中，均不随上述导出迁移。</div>
            </div>
          </div>
        )}
      </main>
      </div>
      </>}
    </div>
  );
}
