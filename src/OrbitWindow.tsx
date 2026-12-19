import { useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { invoke } from "@tauri-apps/api/core";
import { OrbitIcon } from "./OrbitIcon";
import { directionsOf, functionLabel } from "./prefsModel";
import Wheel from "./Wheel";
import type { Prefs, Project, WheelFunction } from "./types";

type OrbitStatus = {
  projects: Project[];
  active: string;
  prefs: Prefs;
  visible?: boolean;
  session?: number;
  docked?: boolean;
};

export default function OrbitWindow() {
  const [data, setData] = useState<{ projects: Project[]; active: string; prefs: Prefs }>({
    projects: [],
    active: "",
    prefs: {},
  });
  const [session, setSession] = useState(0);
  const [layout, setLayout] = useState<"full" | "docked">("full");
  const [visible, setVisible] = useState(false);

  const [selected,select] = useState<WheelFunction>();
  const [query,search] = useState("");
  const back = () => invoke("orbit_dock",{docked:false});

  // 无边框窗口没有标题栏，得自己提供拖动区
  function dragOrbit(e: React.PointerEvent<HTMLElement>) {
    if (e.button !== 0) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest("button, input, select, textarea, a")) return;
    void invoke("start_window_drag").catch(() => {});
  }
  useEffect(()=>{
    if(layout!=="docked")return;
    function escape(e:KeyboardEvent){ if(e.key==="Escape")void back(); }
    window.addEventListener("keydown",escape);
    return ()=>window.removeEventListener("keydown",escape);
  },[layout]);
  async function load() {
    try {
      const s = await invoke<OrbitStatus>("orbit_state");
      setData({ projects: s.projects ?? [], active: s.active ?? "", prefs: s.prefs ?? {} });
      setLayout(s.docked ? "docked" : "full");
      if (s.visible && s.session) setSession(s.session);
      setVisible(!!s.visible);
    } catch (e) {
      invoke("js_log", { msg: "orbit_state failed " + String(e) });
    }
  }

  useEffect(() => {
    void load();
    const subs = [
      listen<{ session?: number }>("orbit-shown", ({ payload }) => {
        setLayout("full");
        setVisible(true);
        if (payload?.session) setSession(payload.session);
        void load();
      }),
      listen<OrbitStatus>("orbit-layout", ({ payload }) => {
        setLayout(payload?.docked ? "docked" : "full");
      }),
      listen("orbit-hidden", () => setVisible(false)),
      listen<string>("active-project-changed", ({ payload }) => {
        setData((prev) => ({ ...prev, active: String(payload ?? "") }));
      }),
      listen<Prefs>("prefs-changed", ({ payload }) => {
        setData((prev) => ({ ...prev, prefs: payload ?? {} }));
      }),
    ];
    return () => {
      for (const p of subs) p.then((f) => f());
    };
  }, []);

  async function handleFunction(fn: WheelFunction): Promise<string | void> {
    const child = ({"switch-project":"projects",note:"note",tray:"note",prompts:"main",search:"main","project-docs":"peek",handoff:"peek"} as Partial<Record<WheelFunction,string>>)[fn];
    if(child){
      select(fn);
      search("");
      await invoke("orbit_dock",{docked:true,child});
    }
    try { switch (fn) {
      case "note":
        await invoke("open_note", { tray: false });
        return "已打开随手记";
      case "tray":
        await invoke("open_note", { tray: true });
        return "已打开中转站";
      case "todo":
        await invoke("manager_nav", { page: "workbench", section: "todo" });
        return "已打开待办";
      case "workbench":
        await invoke("manager_nav", { page: "workbench" });
        return "已打开工作台";
      case "prompts":
      case "search":
        await invoke("show_panel_cmd");
        return fn === "search" ? "已打开搜索" : "已打开快捷指令";
      case "project-docs":
        await invoke("open_peek", { mode: "docs" });
        return "已打开项目资料";
      case "handoff":
        await invoke("open_peek", { mode: "handoff" });
        return "已打开交接";
      case "composer":
        await invoke("manager_nav", { page: "composer" });
        return "已打开接手项目";
      case "manager":
        await invoke("manager_nav", { page: "home" });
        return "已打开管理中心";
      default:
        return "";
    }} catch(error) { if(child) await back(); throw error; }
  }

  async function handleProject(p: Project): Promise<string> {
    void invoke("js_log", { msg: "orbit action project=" + p.id });
    await invoke("set_active_project", { id: p.id });
    setData((prev) => ({ ...prev, active: p.id }));
    try {
      await back();
      const prefs = await invoke<Prefs>("prefs_load");
      setData((prev) => ({ ...prev, prefs }));
    } catch {
      /* 停靠失败不影响切换结果 */
    }
    return "已切换 · " + p.name;
  }

  if (!visible) return <div className="orbit-window" aria-hidden="true" />;

  if(layout==="docked"){
    const picking=selected==="switch-project";
    const matches=data.projects.filter(p=>p.name.toLowerCase().includes(query.trim().toLowerCase()));
    return <div className="orbit-tools" onPointerDown={dragOrbit} onClick={e=>{if(e.target===e.currentTarget)void invoke("hide_orbit")}}>
      <nav>
        <button title="返回轮盘" aria-label="返回轮盘" onClick={()=>void back()}><OrbitIcon name="ring"/></button>
        <hr/>
        {directionsOf(data.prefs).map((fn,i)=><button key={i} title={functionLabel(fn)} aria-label={functionLabel(fn)} aria-pressed={selected===fn}
          onClick={()=>void handleFunction(fn).catch(()=>back())}><OrbitIcon name={fn}/></button>)}
      </nav>
      {picking&&<section><header>切换项目<button onClick={()=>void back()} aria-label="关闭">×</button></header>
        <input autoFocus placeholder="搜索项目…" value={query} onChange={e=>search(e.target.value)} onKeyDown={e=>{if(e.key==="Enter"&&!e.nativeEvent.isComposing&&matches.length)void handleProject(matches[0])}}/>
        <small>全部项目 · {matches.length} 项</small>
        <div>{matches.map(p=><button key={p.id} onClick={()=>void handleProject(p)}><OrbitIcon name="project-docs"/>{p.name}{p.id===data.active&&<small>当前项目</small>}</button>)}</div>
      </section>}
    </div>
  }
  return (
    <div className="orbit-window">
      {/* 无边框窗口没有标题栏，这条细栏专门用来拖动轮盘 */}
      <div className="orbit-dragbar" onPointerDown={dragOrbit} title="按住可拖动轮盘">
        <span/>
      </div>
      <Wheel
        key={session}
        mode="orbit"
        session={session}
        layout={layout}
        projects={data.projects}
        active={data.active}
        prefs={data.prefs}
        onFunction={handleFunction}
        onProject={handleProject}
        onClose={() => {
          void invoke("hide_orbit");
        }}
      />
    </div>
  );
}
