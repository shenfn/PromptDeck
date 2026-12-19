import Inbox from "./Inbox";
import { WHEEL_HOTKEY_LABEL } from "./hotkey";
import Composer from "./Composer";
import Wheel from "./Wheel";
import Handoff, { loadDocs, type Doc } from "./Handoff";
import { Markdown } from "./Markdown";
import { useEffect, useMemo, useRef, useState, type ReactNode, type PointerEvent as ReactPointerEvent } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { Note, Prefs, Project, Prompt, RenderCtx, WheelFunction } from "./types";
import { extractInputs, fetchCtx, renderTemplate, type RenderResult } from "./render";
import { listNotes, onNotesChanged } from "./noteStore";
import { entries as inboxEntries, changed as inboxChanged, type Clip } from "./inboxStore";
import {
  clipTitle,
  docKind,
  docPreviewText,
  docProjectName,
  formatWhen,
  groupResults,
  projectPaths,
  searchAll,
  sortPrompts,
  type SearchResult,
} from "./panelSearch";
import "./panelSearch.css";

const ALL = "全部";

type Overlay = {
  prompt: Prompt;
  labels: string[];
  values: Record<string, string>;
  edited: string | null;
};

export default function Panel() {
  // 无边框窗口（decorations:false）没有系统标题栏，得自己提供拖动区
  function startDrag(e: ReactPointerEvent<HTMLElement>) {
    if (e.button !== 0) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest("button, input, select, textarea, a, label")) return;
    void invoke("start_window_drag").catch(() => {});
  }
  const [wheel, openWheel] = useState<"panel" | null>(null);
  const [available, setAvailable] = useState(true);
  const [inbox, showInbox] = useState(false);
  const [compose, setCompose] = useState<string | null>(null);
  const [handoff, setHandoff] = useState<"browse" | "quick" | null>(null);
  const [prompts, setPrompts] = useState<Prompt[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [showContext, setShowContext] = useState<RenderCtx | null>(null);
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState(ALL);
  const [selected, setSelected] = useState(0);
  const [overlay, setOverlay] = useState<Overlay | null>(null);
  // 跨类型检索的缓存数据源
  const [docs, setDocs] = useState<Doc[]>([]);
  const [notes, setNotes] = useState<Note[]>([]);
  const [clips, setClips] = useState<Clip[]>([]);
  const [docPreview, setDocPreview] = useState<Doc | null>(null);
  const [flash, setFlash] = useState("");
  const [partialFailed, setPartialFailed] = useState(false);
  const [prefs, setPrefs] = useState<Prefs>({});
  const failedRef = useRef({ core: false, docs: false, notes: false, clips: false });
  const flashTimer = useRef(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const itemRefs = useRef<(HTMLDivElement | null)[]>([]);

  const syncPartial = () => {
    const f = failedRef.current;
    setPartialFailed(f.core || f.docs || f.notes || f.clips);
  };

  const notify = (msg: string) => {
    setFlash(msg);
    window.clearTimeout(flashTimer.current);
    flashTimer.current = window.setTimeout(() => setFlash(""), 2400);
  };

  const refresh = async () => {
    try {
      const [list, projs, c] = await Promise.all([
        invoke<Prompt[]>("list_prompts"),
        invoke<Project[]>("load_projects"),
        fetchCtx(),
      ]);
      setPrompts(list);
      setProjects(projs);
      setShowContext(c);
      failedRef.current.core = false;
    } catch (e) {
      failedRef.current.core = true;
      console.error("refresh failed", e);
    }
    syncPartial();
  };

  // 读取失败时保留已有数据，只在底部提示「部分数据读取失败」
  const refreshDocs = async () => {
    try {
      setDocs(await loadDocs());
      failedRef.current.docs = false;
    } catch (e) {
      failedRef.current.docs = true;
      console.error("load docs failed", e);
    }
    syncPartial();
  };

  const refreshNotes = async () => {
    try {
      setNotes(await listNotes());
      failedRef.current.notes = false;
    } catch (e) {
      failedRef.current.notes = true;
      console.error("load notes failed", e);
    }
    syncPartial();
  };

  const refreshClips = async () => {
    try {
      setClips(await inboxEntries());
      failedRef.current.clips = false;
    } catch (e) {
      failedRef.current.clips = true;
      console.error("load clips failed", e);
    }
    syncPartial();
  };

  const refreshAll = () => {
    void refresh();
    void refreshDocs();
    void refreshNotes();
    void refreshClips();
  };

  const refreshSide = () => {
    void refreshDocs();
    void refreshNotes();
    void refreshClips();
  };

  useEffect(() => {
    invoke("js_log", { msg: "frontend mounted" });
    refreshAll();
    invoke<boolean>("wheel_available")
      .then(setAvailable)
      .catch(() => {});
    invoke<Prefs>("prefs_load")
      .then((p) => {
        if (p) setPrefs(p);
      })
      .catch(() => {});
    const un1 = listen("prompts-changed", () => {
      void refresh();
    });
    const un2 = listen("panel-shown", () => {
      showInbox(false);
      setCompose(null);
      openWheel(null);
      setOverlay(null);
      setDocPreview(null);
      setQuery("");
      setCategory(ALL);
      setSelected(0);
      window.clearTimeout(flashTimer.current);
      setFlash("");
      // 应用启动瞬间热键可能尚未注册完，每次唤起时重查一次，避免一直显示「快捷键不可用」
      invoke<boolean>("wheel_available")
        .then(setAvailable)
        .catch(() => {});
      refreshAll();
      setTimeout(() => inputRef.current?.focus(), 30);
    });
    const offNotes = onNotesChanged(() => {
      void refreshNotes();
    });
    const onInbox = () => {
      void refreshClips();
    };
    const onFocus = () => {
      refreshSide();
    };
    window.addEventListener(inboxChanged, onInbox);
    window.addEventListener("focus", onFocus);
    return () => {
      un1.then((f) => f());
      un2.then((f) => f());
      offNotes();
      window.removeEventListener(inboxChanged, onInbox);
      window.removeEventListener("focus", onFocus);
      window.clearTimeout(flashTimer.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const categories = useMemo(() => {
    const set = new Set<string>();
    prompts.forEach((p) => set.add(p.category));
    return [ALL, ...Array.from(set).sort((a, b) => a.localeCompare(b, "zh"))];
  }, [prompts]);

  // 分类 chips 只筛指令
  const scopedPrompts = useMemo(
    () => prompts.filter((p) => category === ALL || p.category === category),
    [prompts, category],
  );

  // 空查询：只有指令列表（原有次序）
  const filtered = useMemo(() => sortPrompts(scopedPrompts), [scopedPrompts]);

  // 非空查询：跨类型检索，扁平结果列表
  const searching = query.trim() !== "";
  const results = useMemo(
    () =>
      searchAll({
        query: query.trim(),
        prompts: scopedPrompts,
        docs,
        notes,
        clips,
        projects,
      }),
    [query, scopedPrompts, docs, notes, clips, projects],
  );
  const groups = useMemo(() => groupResults(results), [results]);
  const paths = useMemo(() => projectPaths(projects), [projects]);
  const itemCount = searching ? results.length : filtered.length;

  useEffect(() => {
    setSelected(0);
  }, [query, category]);

  useEffect(() => {
    setSelected((s) => (s < itemCount ? s : Math.max(itemCount - 1, 0)));
  }, [itemCount]);

  useEffect(() => {
    itemRefs.current[selected]?.scrollIntoView({ block: "nearest" });
  }, [selected, itemCount]);

  const startExecute = async (p: Prompt, mode: "paste" | "copy") => {
    try {
      const c = showContext ?? (await fetchCtx());
      const labels = extractInputs(p.body);
      const r = renderTemplate(p.body, c, {});
      if (labels.length > 0 || r.missing.length > 0) {
        setOverlay({
          prompt: p,
          labels,
          values: Object.fromEntries(labels.map((l) => [l, ""])),
          edited: null,
        });
        return;
      }
      await invoke("execute_prompt", { id: p.id, text: r.text, mode });
    } catch (e) {
      invoke("js_log", { msg: "startExecute error: " + String(e) });
    }
  };

  const confirmOverlay = async (mode: "paste" | "copy") => {
    if (!overlay || !showContext) return;
    const r = renderTemplate(overlay.prompt.body, showContext, overlay.values);
    const text = overlay.edited ?? r.text;
    await invoke("execute_prompt", { id: overlay.prompt.id, text, mode });
    setOverlay(null);
  };

  const startComposer = async () => {
    try {
      const s = await invoke<{ projects: Project[]; active: string; prefs?: Prefs }>("orbit_state");
      setProjects(s.projects);
      setCompose(s.active);
      if (s.prefs) setPrefs(s.prefs);
    } catch {
      setCompose("");
    }
  };

  const cycleProject = async () => {
    if (!projects.length) return;
    const idx = projects.findIndex((p) => p.id === showContext?.project?.id);
    const next = projects[(idx + 1) % projects.length];
    await invoke("set_active_project", { id: next.id });
    void refresh();
  };

  const switchActive = async (p: Project) => {
    try {
      await invoke("set_active_project", { id: p.id });
      await refresh();
      notify("已切换当前项目：" + p.name);
    } catch (e) {
      notify("切换失败：" + String(e));
    }
  };

  const closeWheel = () => {
    openWheel(null);
    setTimeout(() => inputRef.current?.focus(), 30);
  };

  const handleWheelFunction = async (fn: WheelFunction): Promise<string | void> => {
    switch (fn) {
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
      case "prompts":
        closeWheel();
        return "已回到指令面板";
      case "search":
        closeWheel();
        return "已回到搜索面板";
      case "switch-project":
        return "";
    }
  };

  const handleWheelProject = async (p: Project): Promise<string> => {
    await invoke("set_active_project", { id: p.id });
    await refresh();
    return "已切换 · " + p.name;
  };

  const closePreview = () => {
    setDocPreview(null);
    setTimeout(() => inputRef.current?.focus(), 30);
  };

  const copyPreview = () => {
    if (!docPreview) return;
    const text = docPreviewText(docPreview) || docPreview.path || "";
    navigator.clipboard
      .writeText(text)
      .then(() => notify("已复制资料内容"))
      .catch(() => notify("复制失败，请手动选中正文复制"));
  };

  const openPreviewInPeek = () => {
    if (!docPreview) return;
    const mode = docKind(docPreview) === "交接" ? "handoff" : "docs";
    invoke("open_peek", { mode }).catch((e) => notify("打开浮窗失败：" + String(e)));
  };

  const runResult = (r: SearchResult, ctrl: boolean) => {
    switch (r.kind) {
      case "prompt":
        void startExecute(r.prompt, ctrl ? "copy" : "paste");
        break;
      case "doc":
        setDocPreview(r.doc);
        break;
      case "note":
        void invoke("open_note", { noteId: r.note.id, tray: false });
        break;
      case "clip":
        void invoke("open_note", { tray: true });
        break;
      case "project":
        if (ctrl) void switchActive(r.project);
        else void invoke("manager_nav", { page: "home", section: r.project.id });
        break;
    }
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // 中文输入法合成期间不处理按键
      if (e.isComposing || e.keyCode === 229) return;

      // 优先级 1：变量填写 overlay
      if (overlay) {
        if (e.key === "Escape") {
          e.preventDefault();
          setOverlay(null);
          return;
        }
        if (e.key === "Enter" && (e.ctrlKey || !(e.target instanceof HTMLTextAreaElement))) {
          e.preventDefault();
          void confirmOverlay(e.ctrlKey ? "copy" : "paste");
        }
        return;
      }

      // 优先级 2：资料预览 overlay（只响应 Esc，避免误开其他面板）
      if (docPreview) {
        if (e.key === "Escape") {
          e.preventDefault();
          closePreview();
        }
        return;
      }

      // 优先级 3：收件箱 / 接手 / 交接 / 轮盘打开时，沿用各自内部逻辑
      if (inbox || compose !== null || handoff || wheel) return;

      if (e.ctrlKey && e.key.toLowerCase() === "i") {
        e.preventDefault();
        showInbox(true);
        return;
      }
      if (e.ctrlKey && e.key.toLowerCase() === "j") {
        e.preventDefault();
        void startComposer();
        return;
      }
      if (e.ctrlKey && e.key.toLowerCase() === "s") {
        e.preventDefault();
        // 面板窗口只有 680x520，塞不下交接弹窗；改到管理中心打开（窗口 1080x720）
        setFlash("交接已转到管理中心打开");
        invoke("manager_nav", { page: "handoff" }).catch((err) => setFlash("打开交接失败：" + String(err)));
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        invoke("hide_panel_cmd");
        return;
      }
      if (e.key === "Tab") {
        e.preventDefault();
        void cycleProject();
        return;
      }
      if (e.ctrlKey && e.key.toLowerCase() === "m") {
        e.preventDefault();
        invoke("open_manager");
        return;
      }

      if (e.key === "ArrowDown") {
        e.preventDefault();
        setSelected((s) => Math.min(s + 1, Math.max(itemCount - 1, 0)));
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        setSelected((s) => Math.max(s - 1, 0));
        return;
      }
      if (e.key === "Enter") {
        e.preventDefault();
        if (searching) {
          const r = results[selected];
          if (r) runResult(r, e.ctrlKey);
        } else {
          const p = filtered[selected];
          if (p) void startExecute(p, e.ctrlKey ? "copy" : "paste");
        }
        return;
      }
      // 数字键 1-9：只在空查询时选指令
      if (!searching && /^[1-9]$/.test(e.key) && !e.ctrlKey && !e.altKey && !e.metaKey) {
        const p = filtered[Number(e.key) - 1];
        if (p) {
          e.preventDefault();
          void startExecute(p, "paste");
        }
        return;
      }
      // F1-F12：指令快捷键（非空查询时也保留）
      if (/^F([1-9]|1[0-2])$/i.test(e.key)) {
        const p = prompts.find((x) => x.shortcut.toUpperCase() === e.key.toUpperCase());
        if (p) {
          e.preventDefault();
          void startExecute(p, e.ctrlKey ? "copy" : "paste");
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    overlay,
    docPreview,
    inbox,
    compose,
    wheel,
    handoff,
    query,
    searching,
    results,
    filtered,
    selected,
    itemCount,
    prompts,
    showContext,
    projects,
  ]);

  const overlayRender: RenderResult | null =
    overlay && showContext
      ? renderTemplate(overlay.prompt.body, showContext, overlay.values)
      : null;

  function renderResultRow(r: SearchResult, index: number): ReactNode {
    const cls = "item sr-item" + (index === selected ? " active" : "");
    const setRef = (el: HTMLDivElement | null) => {
      itemRefs.current[index] = el;
    };
    const onMove = () => setSelected(index);
    switch (r.kind) {
      case "prompt": {
        const p = r.prompt;
        return (
          <div
            key={r.key}
            ref={setRef}
            className={cls}
            onMouseMove={onMove}
            onClick={() => void startExecute(p, "paste")}
          >
            <div className="item-head">
              <span className="sr-badge sr-badge-prompt">指令</span>
              <span className="title">{p.title}</span>
              {p.pinned && (
                <span className="pin" title="置顶">
                  📌
                </span>
              )}
              {p.shortcut && <kbd>{p.shortcut}</kbd>}
              <span className="cat">{p.category}</span>
              <span className="spacer" />
              {p.useCount > 0 && <span className="used">用过 {p.useCount} 次</span>}
            </div>
            <div className="item-body">{p.body.replace(/\s+/g, " ").slice(0, 90)}</div>
            {p.tags.length > 0 && (
              <div className="item-tags">
                {p.tags.map((t) => (
                  <span key={t}>#{t}</span>
                ))}
              </div>
            )}
          </div>
        );
      }
      case "doc": {
        const d = r.doc;
        return (
          <div
            key={r.key}
            ref={setRef}
            className={cls}
            onMouseMove={onMove}
            onClick={() => setDocPreview(d)}
          >
            <div className="item-head">
              <span className="sr-badge sr-badge-doc">资料·{docKind(d)}</span>
              <span className="title">{d.title || "未命名资料"}</span>
              <span className="spacer" />
              <span className="sr-sub">{formatWhen(d.time)}</span>
            </div>
            <div className="sr-sub">{r.projectName} · Enter 预览资料</div>
          </div>
        );
      }
      case "note": {
        const n = r.note;
        return (
          <div
            key={r.key}
            ref={setRef}
            className={cls}
            onMouseMove={onMove}
            onClick={() => void invoke("open_note", { noteId: n.id, tray: false })}
          >
            <div className="item-head">
              <span className="sr-badge sr-badge-note">随手记</span>
              <span className="title">{r.title}</span>
              <span className="spacer" />
              <span className="sr-sub">{formatWhen(n.updatedAt)}</span>
            </div>
            <div className="sr-sub">{r.projectName ?? "未归类"} · Enter 打开随手记</div>
          </div>
        );
      }
      case "clip": {
        const c = r.clip;
        return (
          <div
            key={r.key}
            ref={setRef}
            className={cls}
            onMouseMove={onMove}
            onClick={() => void invoke("open_note", { tray: true })}
          >
            <div className="item-head">
              <span className="sr-badge sr-badge-clip">中转站·{c.kind}</span>
              <span className="title">{clipTitle(c)}</span>
              <span className="spacer" />
              <span className="sr-sub">{formatWhen(c.time)}</span>
            </div>
            <div className="sr-sub">{r.projectName} · Enter 打开中转站</div>
          </div>
        );
      }
      case "project": {
        const p = r.project;
        return (
          <div
            key={r.key}
            ref={setRef}
            className={cls}
            onMouseMove={onMove}
            onClick={() => void invoke("manager_nav", { page: "home", section: p.id })}
          >
            <div className="item-head">
              <span className="sr-badge sr-badge-project">项目</span>
              <span className="title">{p.name}</span>
            </div>
            <div className="sr-sub">
              {r.path !== p.name ? r.path + " · " : ""}Enter 浏览项目主页 · Ctrl+Enter 设为当前
            </div>
          </div>
        );
      }
    }
  }

  return (
    <div className={wheel ? "panel spinning" : "panel"}>
      {wheel && (
        <Wheel
          key={wheel}
          mode="embedded"
          projects={projects}
          active={showContext?.project?.id}
          prefs={prefs}
          onFunction={handleWheelFunction}
          onProject={handleWheelProject}
          onClose={closeWheel}
        />
      )}
      <div className="search-row" onPointerDown={startDrag} title="按住空白处可拖动窗口">
        <input
          ref={inputRef}
          className="search"
          autoFocus
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="搜索指令、项目资料、随手记、中转站、项目…"
          spellCheck={false}
        />
        <button className="wheel-trigger" title="接手项目 (Ctrl+J)" onClick={() => void startComposer()}>
          接手项目
        </button>
        <button className="wheel-trigger" onClick={() => openWheel("panel")}>
          ◉ 项目轮盘 · {available ? WHEEL_HOTKEY_LABEL : "快捷键不可用"}
        </button>
        <button className="close-btn" title="关闭 (Esc)" onClick={() => invoke("hide_panel_cmd")}>
          ✕
        </button>
      </div>

      <div className="cats">
        {categories.map((c) => (
          <button
            key={c}
            className={"chip" + (c === category ? " chip-active" : "")}
            onClick={() => setCategory(c)}
          >
            {c}
          </button>
        ))}
      </div>

      {!searching && (
        <div className="list">
          {filtered.length === 0 && <div className="empty">没有匹配的指令</div>}
          {filtered.map((p, i) => (
            <div
              key={p.id}
              ref={(el) => {
                itemRefs.current[i] = el;
              }}
              className={"item" + (i === selected ? " active" : "")}
              onMouseMove={() => setSelected(i)}
              onClick={() => void startExecute(p, "paste")}
            >
              <div className="item-head">
                <span className="title">{p.title}</span>
                {p.pinned && (
                  <span className="pin" title="置顶">
                    📌
                  </span>
                )}
                {p.shortcut && <kbd>{p.shortcut}</kbd>}
                <span className="cat">{p.category}</span>
                <span className="spacer" />
                {p.useCount > 0 && <span className="used">用过 {p.useCount} 次</span>}
              </div>
              <div className="item-body">{p.body.replace(/\s+/g, " ").slice(0, 90)}</div>
              {p.tags.length > 0 && (
                <div className="item-tags">
                  {p.tags.map((t) => (
                    <span key={t}>#{t}</span>
                  ))}
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {searching && (
        <div className="list search-results">
          {results.length === 0 && (
            <div className="empty search-empty">
              <div>没有匹配的指令、资料、随手记或中转站记录</div>
              <small>可搜索：本机指令、已保存的项目资料与交接、随手记、中转站留存条目、项目档案</small>
            </div>
          )}
          {groups.map((g) => (
            <section key={g.kind} className="sr-group">
              <div className="sr-group-head">
                <span className="sr-group-title">{g.label}</span>
                <span className="sr-group-count">{g.items.length}</span>
              </div>
              {g.items.map(({ result, index }) => renderResultRow(result, index))}
            </section>
          ))}
        </div>
      )}

      {overlay && overlayRender && (
        <div className="overlay">
          <div className="overlay-head">
            <span className="overlay-title">{overlay.prompt.title}</span>
            <span className="overlay-hint">
              {overlay.labels.length > 0 ? "填写变量 · " : ""}Enter 粘贴 · Ctrl+Enter 只复制 · Esc 返回
            </span>
          </div>
          {overlay.labels.map((l, i) => (
            <label key={l} className="field">
              <span className="field-label">{l}</span>
              <input
                className="field-input"
                autoFocus={i === 0}
                value={overlay.values[l] ?? ""}
                onChange={(e) =>
                  setOverlay({
                    ...overlay,
                    values: { ...overlay.values, [l]: e.target.value },
                    edited: null,
                  })
                }
              />
            </label>
          ))}
          {overlayRender.missing.length > 0 && (
            <div className="warn">
              缺少变量：{overlayRender.missing.map((m) => `{{${m}}}`).join(" ")}
              （到管理中心 → 项目档案 配置工作区/项目）
            </div>
          )}
          <textarea
            className="preview"
            value={overlay.edited ?? overlayRender.text}
            onChange={(e) => setOverlay({ ...overlay, edited: e.target.value })}
            spellCheck={false}
          />
          <div className="overlay-actions">
            <button className="ui-btn primary" onClick={() => confirmOverlay("paste")}>
              粘贴 (Enter)
            </button>
            <button className="ui-btn" onClick={() => confirmOverlay("copy")}>
              只复制 (Ctrl+Enter)
            </button>
            <button className="ui-btn ghost" onClick={() => setOverlay(null)}>
              返回 (Esc)
            </button>
          </div>
        </div>
      )}

      {docPreview && (
        <div className="overlay doc-preview">
          <div className="overlay-head">
            <span className="overlay-title">{docPreview.title || "未命名资料"}</span>
            <span className="overlay-hint">
              资料预览 · {docKind(docPreview)} · {docProjectName(docPreview, paths)}
              （浏览其他项目不会切换当前项目）
            </span>
          </div>
          {docPreviewText(docPreview) ? (
            <Markdown body={docPreviewText(docPreview)} />
          ) : (
            <div className="warn">
              读不到正文：这条{docKind(docPreview)}记录既没有保存正文，也没有快照
              {docPreview.path ? "（只记录了路径：" + docPreview.path + "）" : ""}
            </div>
          )}
          <div className="overlay-actions">
            <button className="ui-btn primary" onClick={copyPreview}>
              复制内容
            </button>
            <button className="ui-btn" onClick={openPreviewInPeek}>
              在资料浮窗打开
            </button>
            <button className="ui-btn ghost" onClick={closePreview}>
              返回 (Esc)
            </button>
          </div>
        </div>
      )}

      {inbox && <Inbox projects={projects} close={() => showInbox(false)} />}
      {compose !== null && (
        <Composer
          initial={compose}
          projects={projects}
          prompts={prompts}
          close={() => setCompose(null)}
        />
      )}
      {handoff && (
        <Handoff
          projects={projects}
          quick={handoff === "quick"}
          close={() => setHandoff(null)}
        />
      )}
      <div className="footer">
        <span className="footer-left">
          {flash ? (
            <span className="sr-flash">{flash}</span>
          ) : partialFailed ? (
            <span
              className="sr-flash"
              title="项目资料、随手记或中转站读取失败，已保留此前读取到的内容"
            >
              部分数据读取失败
            </span>
          ) : (
            <span>Enter 执行 · Ctrl+S 存交接</span>
          )}
        </span>
        <span className="footer-right">
          <button title="Ctrl+I" className="link-btn" onClick={() => showInbox(true)}>
            收件箱
          </button>
          <button className="link-btn" onClick={() => setHandoff("browse")}>
            交接文档
          </button>
          <span title="Tab 切换当前项目">
            项目：{showContext?.project?.name ?? "未选择"}（Tab 切）
          </span>
          <button className="link-btn" title="打开管理中心 (Ctrl+M)" onClick={() => invoke("open_manager")}>
            管理 ⚙
          </button>
          <span>{itemCount} 条</span>
        </span>
      </div>
    </div>
  );
}
