import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import NoteEditor, { type EditorRequest } from "./NoteEditor";
import Tray from "./Tray";
import { onNoteCommand, sendInsert } from "./noteBus";
import { listNotes, onNotesChanged } from "./noteStore";
import { summaryOf } from "./noteText";
import { projectTree } from "./projectTree";
import type { Note, Project } from "./types";
import "./note.css";

type NoteReq = { noteId?: string | null; tray?: boolean; project?: string | null };
type OrbitState = { projects?: Project[]; active?: string };
type LayoutPayload = { expanded?: boolean };

const PIN_KEY = "pd-note-pinned";

// 待处理请求只能取一次；StrictMode 会重复跑 effect，这里用同一个 promise 兜住，避免第二次拿到空值
let bootTake: Promise<NoteReq | null> | null = null;
function takeBootRequest(): Promise<NoteReq | null> {
  if (!bootTake) bootTake = invoke<NoteReq | null>("note_take").catch(() => null);
  return bootTake;
}

function clockText(ts: number): string {
  const d = new Date(ts);
  const now = new Date();
  const hm = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  if (d.toDateString() === now.toDateString()) return hm;
  return `${d.getMonth() + 1}-${d.getDate()} ${hm}`;
}

export default function NoteWindow() {
  const [request, setRequest] = useState<EditorRequest & { key: number }>({ kind: "resume", key: 0 });
  const [projects, setProjects] = useState<Project[]>([]);
  const [active, setActive] = useState<Note | null>(null);
  const [status, setStatus] = useState("");
  const [trayOpen, setTrayOpen] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [pinned, setPinned] = useState<boolean>(() => localStorage.getItem(PIN_KEY) !== "0");
  const [pop, setPop] = useState(false);
  const [notes, setNotes] = useState<Note[]>([]);
  // 草稿列表的项目范围：默认只看当前项目，选「全部项目」看全部
  const [scope, setScope] = useState<string | null>(null);
  const [activeProject, setActiveProject] = useState("");

  const projectOptions = useMemo(() => projectTree(projects), [projects]);
  const scopeId = scope ?? activeProject;
  const visibleNotes = useMemo(() => {
    if (scopeId === "*") return notes;
    if (!scopeId) return notes.filter((n) => !n.project);
    const children = new Set(
      projectOptions.filter((r) => r.ancestors.includes(scopeId)).map((r) => r.project.id),
    );
    return notes.filter((n) => n.project === scopeId || children.has(n.project));
  }, [notes, scopeId, projectOptions]);

  const keyRef = useRef(0);
  const activeProjectRef = useRef("");
  const expandedRef = useRef(false);
  const trayOpenRef = useRef(false);
  const pinnedRef = useRef(pinned);
  pinnedRef.current = pinned;
  useEffect(() => {
    expandedRef.current = expanded;
  }, [expanded]);
  useEffect(() => {
    trayOpenRef.current = trayOpen;
  }, [trayOpen]);

  // ---------- 项目与当前项目 ----------

  function refreshProjects() {
    invoke<OrbitState>("orbit_state")
      .then((st) => {
        setProjects(st.projects ?? []);
        activeProjectRef.current = st.active ?? "";
        setActiveProject(st.active ?? "");
      })
      .catch(() => {
        /* 项目列表读不到时仍可编辑记录 */
      });
  }

  // ---------- 请求入口 ----------

  function openTray() {
    if (expandedRef.current || trayOpenRef.current) {
      trayOpenRef.current = true;
      setTrayOpen(true);
      return;
    }
    // 先展开窗口，再显示侧栏，避免侧栏挤在窄窗口里
    invoke("note_window_expand", { expanded: true })
      .then(() => {
        expandedRef.current = true;
        setExpanded(true);
        trayOpenRef.current = true;
        setTrayOpen(true);
      })
      .catch(() => {
        trayOpenRef.current = true;
        setTrayOpen(true);
      });
  }

  function closeTray() {
    trayOpenRef.current = false;
    setTrayOpen(false);
    setExpanded(false);
    expandedRef.current = false;
    void invoke("note_window_expand", { expanded: false }).catch(() => {});
    window.setTimeout(() => {
      document.querySelector<HTMLTextAreaElement>(".note-editor textarea")?.focus();
    }, 0);
  }

  function toggleTray() {
    if (trayOpen) closeTray();
    else openTray();
  }

  function applyReq(req: NoteReq) {
    if (req.tray) openTray();
    else if (trayOpenRef.current) closeTray();
    if (req.noteId) {
      setRequest({ kind: "note", id: req.noteId, key: ++keyRef.current });
      return;
    }
    if (req.project) {
      setRequest({
        kind: "blank",
        project: req.project,
        originProject: req.project,
        source: "wheel",
        key: ++keyRef.current,
      });
      return;
    }
    setRequest({ kind: "resume", originProject: activeProjectRef.current, key: ++keyRef.current });
  }

  function newBlank() {
    setPop(false);
    setRequest({ kind: "blank", originProject: activeProjectRef.current, source: "note", key: ++keyRef.current });
  }

  function pickNote(id: string) {
    setPop(false);
    setRequest({ kind: "note", id, key: ++keyRef.current });
  }

  async function togglePin() {
    const next = !pinnedRef.current;
    pinnedRef.current = next;
    setPinned(next);
    localStorage.setItem(PIN_KEY, next ? "1" : "0");
    try {
      await invoke("note_window_pin", { pinned: next });
    } catch {
      /* 置顶失败时保留按钮状态，下次点击可重试 */
    }
  }

  async function toggleExpand() {
    const next = !expandedRef.current;
    try {
      await invoke("note_window_expand", { expanded: next });
      expandedRef.current = next;
      setExpanded(next);
    } catch {
      /* 忽略：窗口尺寸异常不影响编辑 */
    }
  }

  useEffect(()=>{
    function escape(e:KeyboardEvent){
      if(e.key==="Escape"&&!e.isComposing&&!e.defaultPrevented&&!document.querySelector(".note-pop,dialog[open]"))hideWindow();
    }
    window.addEventListener("keydown",escape);
    return ()=>window.removeEventListener("keydown",escape);
  },[]);
  function hideWindow() {
    // 先让编辑器失焦提交当前内容，再隐藏窗口
    document.querySelector<HTMLTextAreaElement>(".note-editor textarea")?.blur();
    void invoke("hide_aux_window").catch(() => {});
  }

  function onHeadPointerDown(e: ReactPointerEvent<HTMLDivElement>) {
    if (e.button !== 0) return;
    const target = e.target;
    if (target instanceof Element && target.closest("button, input, select, textarea, .note-pop")) return;
    void invoke("start_window_drag").catch(() => {});
  }

  // ---------- 启动握手与事件 ----------

  useEffect(() => {
    let alive = true;
    refreshProjects();

    const offOpen = listen<NoteReq>("note-open", (ev) => {
      if (!alive) return;
      applyReq(ev.payload ?? {});
      refreshProjects();
    });

    takeBootRequest().then((pending) => {
      if (!alive || !pending) return;
      applyReq(pending);
    });

    return () => {
      alive = false;
      void offOpen.then((f) => f()).catch(() => {});
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const off = listen<LayoutPayload>("note-layout", (ev) => {
      const next = !!ev.payload?.expanded;
      expandedRef.current = next;
      setExpanded(next);
    });
    return () => {
      void off.then((f) => f()).catch(() => {});
    };
  }, []);

  useEffect(() => {
    void invoke("note_window_pin", { pinned: pinnedRef.current }).catch(() => {});
  }, []);

  useEffect(
    () =>
      onNoteCommand((cmd) => {
        if (cmd.type !== "new-note") return;
        setPop(false);
        setRequest({
          kind: "blank",
          project: cmd.project ?? "",
          originProject: cmd.originProject ?? activeProjectRef.current,
          source: cmd.source ?? "tray",
          key: ++keyRef.current,
        });
        const first = cmd.first;
        if (first) window.setTimeout(() => sendInsert(first), 80);
      }),
    [],
  );

  // ---------- 草稿浮层 ----------

  useEffect(() => {
    if (!pop) return;
    let alive = true;
    const load = () => {
      listNotes()
        .then((rows) => {
          if (alive) setNotes(rows);
        })
        .catch(() => {
          if (alive) setNotes([]);
        });
    };
    load();
    const off = onNotesChanged(() => load());
    return () => {
      alive = false;
      off();
    };
  }, [pop]);

  useEffect(() => {
    if (!pop) return;
    const onDown = (e: PointerEvent) => {
      const target = e.target;
      if (!(target instanceof Element)) return;
      if (target.closest(".note-pop") || target.closest("[data-pop-btn]")) return;
      setPop(false);
    };
    document.addEventListener("pointerdown", onDown, true);
    return () => document.removeEventListener("pointerdown", onDown, true);
  }, [pop]);

  return (
    <div className="note-shell" data-status={status}>      <div className="note-head" onPointerDown={onHeadPointerDown}>
        <span className="note-head-title">随手记</span>
        <div className="note-head-actions">
          <button className="ui-btn sm" type="button" onClick={newBlank}>
            ＋ 新建
          </button>
          <button
            className="ui-btn sm"
            type="button"
            data-pop-btn
            aria-pressed={pop}
            onClick={() => setPop((v) => !v)}
          >
            草稿
          </button>
          <button className="ui-btn sm" type="button" aria-pressed={pinned} onClick={() => void togglePin()}>
            置顶
          </button>
          <button className="ui-btn sm" type="button" aria-pressed={trayOpen} onClick={toggleTray}>
            中转站
          </button>
          <button className="ui-btn sm" type="button" onClick={() => void toggleExpand()}>
            {expanded ? "缩小" : "展开"}
          </button>
          <button className="ui-btn sm" type="button" onClick={hideWindow}>
            关闭
          </button>
        </div>
      </div>

      {pop && (
        <div className="note-pop" role="dialog" aria-label="草稿列表">
          <div className="note-pop-scope">
            <select
              className="ui-select"
              aria-label="草稿列表项目范围"
              value={scope ?? activeProject}
              onChange={(e) => setScope(e.target.value === "*" ? "*" : e.target.value)}
            >
              <option value="*">全部项目</option>
              {!activeProject && <option value="">未归类</option>}
              {projectOptions.map((o) => (
                <option key={o.project.id} value={o.project.id}>
                  {o.path}
                </option>
              ))}
            </select>
          </div>
          {visibleNotes.length === 0 ? (
            <div className="note-pop-empty">
              {notes.length === 0 ? "还没有记录，写点什么就会出现在这里" : "这个项目下还没有记录"}
            </div>
          ) : (
            <div className="note-pop-list">
              {visibleNotes.map((n) => (
                <button
                  key={n.id}
                  type="button"
                  className={`note-pop-item${active?.id === n.id ? " active" : ""}`}
                  onClick={() => pickNote(n.id)}
                >
                  <span className="note-pop-sum">{summaryOf(n.body)}</span>
                  <span className="note-pop-time">{clockText(n.updatedAt)}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      <div className="note-body">
        <NoteEditor request={request} projects={projects} onNoteChange={setActive} onStatusChange={setStatus} />
        {trayOpen && (
          <aside className="note-tray-wrap">
            <Tray projects={projects} onClose={closeTray} />
          </aside>
        )}
      </div>
    </div>
  );
}
