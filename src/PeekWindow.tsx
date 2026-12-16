import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as RPointerEvent,
} from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { Project, RenderCtx } from "./types";
import { projectTree } from "./projectTree";
import { loadDocs, type Doc } from "./Handoff";
import { candidates } from "./candidates";
import { Markdown } from "./Markdown";
import "./peek.css";

type Mode = "docs" | "handoff";
type Faults = { projects?: string; docs?: string };

type PeekItem = {
  key: string;
  title: string;
  kind: string;
  project: string;
  projectLabel: string;
  date: string;
  time?: number;
  /** 记录关联的本机路径（目录类记录用正文作为路径） */
  path?: string;
  body: string;
  snapshot?: string;
  /** 项目档案里关联的本机笔记：正文需要按需 read_source */
  localNote?: string;
};

type DraftForm = {
  project: string;
  title: string;
  body: string;
  path: string;
  snapshot?: string;
  snapshotNote: string;
  busy: boolean;
  error: string;
};

const KIND_ORDER = ["交接", "长期记忆", "短期记忆", "目录", "链接", "数据库", "服务器", "关联笔记"];

// StrictMode 会重复执行挂载副作用，模块级缓存保证 peek_take() 的结果不丢
let bootTake: Promise<{ mode?: string } | null> | null = null;
function takePeekRequest(): Promise<{ mode?: string } | null> {
  if (!bootTake) {
    bootTake = invoke<{ mode?: string } | null>("peek_take").catch(() => null);
  }
  return bootTake;
}

function kindRank(kind: string): number {
  const i = KIND_ORDER.indexOf(kind);
  return i < 0 ? 99 : i;
}

export default function PeekWindow() {
  const [mode, setMode] = useState<Mode>("docs");
  const [projects, setProjects] = useState<Project[]>([]);
  const [docs, setDocs] = useState<Doc[]>([]);
  const [selectedProject, setSelectedProject] = useState("");
  const [query, setQuery] = useState("");
  const [lockedKey, setLockedKey] = useState<string | null>(null);
  const [previewKey, setPreviewKey] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [form, setForm] = useState<DraftForm | null>(null);
  const [notice, setNotice] = useState("");
  const [faults, setFaults] = useState<Faults>({});
  const [live, setLive] = useState<{ key: string; text?: string; error?: string } | null>(null);

  const hoverTimer = useRef<number | null>(null);
  const lockedRef = useRef(false);

  useEffect(() => {
    lockedRef.current = lockedKey !== null;
  }, [lockedKey]);

  const rows = useMemo(() => projectTree(projects), [projects]);

  // ---------- 悬停预览 / 锁定 ----------

  const cancelHover = useCallback(() => {
    if (hoverTimer.current !== null) {
      window.clearTimeout(hoverTimer.current);
      hoverTimer.current = null;
    }
  }, []);

  const clearPreview = useCallback(() => {
    cancelHover();
    setLockedKey(null);
    setPreviewKey(null);
  }, [cancelHover]);

  useEffect(() => cancelHover, [cancelHover]);

  function hoverItem(key: string) {
    if (lockedRef.current) return;
    cancelHover();
    hoverTimer.current = window.setTimeout(() => {
      hoverTimer.current = null;
      if (!lockedRef.current) setPreviewKey(key);
    }, 180);
  }

  function lockItem(key: string) {
    cancelHover();
    setLockedKey(key);
    setPreviewKey(key);
  }

  // ---------- 数据读取 ----------

  const refreshDocs = useCallback(async () => {
    try {
      setDocs(await loadDocs());
      setFaults((f) => (f.docs ? { ...f, docs: undefined } : f));
    } catch (e) {
      setFaults((f) => ({ ...f, docs: "读取资料失败：" + String(e) }));
    }
  }, []);

  const refreshProjects = useCallback(async () => {
    let list: Project[] | null = null;
    try {
      list = await invoke<Project[]>("load_projects");
      setProjects(list);
      setFaults((f) => (f.projects ? { ...f, projects: undefined } : f));
    } catch (e) {
      setFaults((f) => ({ ...f, projects: "读取项目失败：" + String(e) }));
    }
    // 只用来确定默认浏览的项目，不在浮窗里切换全局当前项目
    let activeId = "";
    try {
      const ctx = await invoke<RenderCtx>("render_context");
      activeId = ctx?.activeProjectId ?? "";
    } catch (e) {
      setFaults((f) => ({ ...f, projects: "读取当前项目失败：" + String(e) }));
    }
    if (!list) return;
    const treeRows = projectTree(list);
    setSelectedProject((prev) => {
      if (prev && treeRows.some((r) => r.project.id === prev)) return prev;
      if (activeId && treeRows.some((r) => r.project.id === activeId)) return activeId;
      return treeRows[0]?.project.id ?? "";
    });
  }, []);

  // 挂载时先取待处理模式，再监听后续打开（窗口加载可能晚于事件）
  useEffect(() => {
    let disposed = false;
    let off: (() => void) | undefined;
    const apply = (payload: { mode?: string } | null | undefined) => {
      const m = payload?.mode;
      if (m === "docs" || m === "handoff") {
        setMode(m);
        setForm(null);
        clearPreview();
      }
    };
    void (async () => {
      try {
        const req = await takePeekRequest();
        if (disposed) return;
        apply(req);
      } catch (e) {
        if (!disposed) setFaults((f) => ({ ...f, docs: "读取打开模式失败：" + String(e) }));
      }
      void refreshDocs();
      void refreshProjects();
      if (disposed) return;
      try {
        const un = await listen<{ mode?: string }>("peek-open", (ev) => {
          apply(ev.payload);
          void refreshDocs();
          void refreshProjects();
        });
        if (disposed) {
          un();
          return;
        }
        off = un;
        // 监听注册期间可能又有打开请求到达：再取一次，避免漏掉
        const late = await invoke<{ mode?: string } | null>("peek_take").catch(() => null);
        if (!disposed && late) apply(late);
      } catch (e) {
        if (!disposed) setFaults((f) => ({ ...f, docs: "监听窗口事件失败：" + String(e) }));
      }
    })();
    return () => {
      disposed = true;
      off?.();
    };
  }, [refreshDocs, refreshProjects, clearPreview]);

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(""), 2600);
    return () => clearTimeout(timer);
  }, [notice]);

  // ---------- 目录条目 ----------

  const items = useMemo<PeekItem[]>(() => {
    const labelOf = (id: string) => rows.find((r) => r.project.id === id)?.path ?? "";
    const inProject = (d: Doc) =>
      d.project === selectedProject || (d.shared ?? []).some((s) => s === selectedProject || s === "*");
    const toItem = (d: Doc): PeekItem => {
      const kind = d.kind ?? "交接";
      return {
        key: "doc:" + d.id,
        title: d.title || "未命名记录",
        kind,
        project: d.project,
        projectLabel: labelOf(d.project) || d.name || "未归类",
        date: new Date(d.time).toLocaleDateString(),
        time: d.time,
        path: d.path,
        body: d.body ?? "",
        snapshot: d.snapshot,
      };
    };

    let list: PeekItem[] = [];
    if (mode === "docs") {
      list = docs.filter(inProject).map(toItem);
      const project = projects.find((p) => p.id === selectedProject);
      for (const notePath of project?.notes ?? []) {
        const file = notePath.split(/[\\/]/).pop() ?? notePath;
        const title = file.replace(/\.(md|markdown|txt)$/i, "");
        const m = title.match(/(20\d\d)(\d\d)(\d\d)/);
        list.push({
          key: "file:" + notePath,
          title,
          kind: "关联笔记",
          project: selectedProject,
          projectLabel: labelOf(selectedProject) || project?.name || "未归类",
          date: m ? [m[1], m[2], m[3]].join(".") : "",
          path: notePath,
          body: "",
          localNote: notePath,
        });
      }
    } else {
      list = docs
        .filter((d) => (d.kind ?? "交接") === "交接" && inProject(d))
        .map(toItem);
    }

    const q = query.trim().toLowerCase();
    return list
      .filter(
        (it) =>
          !q ||
          [it.title, it.path ?? "", it.kind, it.body, it.snapshot ?? "", it.projectLabel]
            .join("\n")
            .toLowerCase()
            .includes(q),
      )
      .sort(
        (a, b) =>
          kindRank(a.kind) - kindRank(b.kind) ||
          (b.time ?? 0) - (a.time ?? 0) ||
          a.title.localeCompare(b.title),
      );
  }, [mode, docs, projects, rows, selectedProject, query]);

  const groups = useMemo(() => {
    if (mode !== "docs") return [];
    const map = new Map<string, PeekItem[]>();
    for (const it of items) {
      const arr = map.get(it.kind);
      if (arr) arr.push(it);
      else map.set(it.kind, [it]);
    }
    return Array.from(map.entries()).sort((a, b) => kindRank(a[0]) - kindRank(b[0]));
  }, [items, mode]);

  const activeKey = lockedKey ?? previewKey;
  const current = useMemo(() => items.find((it) => it.key === activeKey) ?? null, [items, activeKey]);

  // 关联笔记按需读取原文件
  useEffect(() => {
    const notePath = current?.localNote;
    if (!notePath || !current) {
      setLive(null);
      return;
    }
    const key = current.key;
    let valid = true;
    setLive({ key });
    invoke<string>("read_source", { path: notePath })
      .then((text) => {
        if (valid) setLive({ key, text });
      })
      .catch((e) => {
        if (valid) setLive({ key, error: "原文件不可用：" + String(e) });
      });
    return () => {
      valid = false;
    };
  }, [current?.key, current?.localNote]);

  // ---------- 键盘 ----------

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      if (form) {
        setForm(null);
        return;
      }
      if (expanded) {
        setExpanded(false);
        return;
      }
      if (lockedKey || previewKey) {
        clearPreview();
        return;
      }
      void invoke("hide_aux_window").catch(() => {});
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [form, expanded, lockedKey, previewKey, clearPreview]);

  // ---------- 操作 ----------

  async function copy(text: string, what = "内容") {
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setNotice("已复制" + what);
    } catch {
      setNotice("复制失败，请手动选择文字");
    }
  }

  function reveal(path: string) {
    const target = path.trim();
    if (!target) return;
    invoke("reveal_record_source", { path: target }).catch((e) => setNotice("打开原路径失败：" + String(e)));
  }

  function switchMode(next: Mode) {
    if (next === mode) return;
    setMode(next);
    setForm(null);
    clearPreview();
  }

  function openForm() {
    cancelHover();
    setExpanded(false);
    setForm({
      project: selectedProject,
      title: "",
      body: "",
      path: "",
      snapshotNote: "",
      busy: false,
      error: "",
    });
  }

  async function fillFromClipboard() {
    if (!form || form.busy) return;
    setForm({ ...form, busy: true, error: "" });
    try {
      const ctx = await invoke<RenderCtx>("render_context");
      const body = ctx?.clipboard ?? "";
      const found = candidates(body);
      let snapshot: string | undefined;
      let snapshotNote = "";
      if (found[0]) {
        try {
          snapshot = await invoke<string>("read_source", { path: found[0] });
          snapshotNote = "已读取保存时快照";
        } catch (e) {
          snapshotNote = "原文件读不到，将只保存正文：" + String(e);
        }
      }
      setForm((f) => {
        if (!f) return f;
        const path = found[0] ?? "";
        const keepSnapshot = !path || path === f.path;
        return {
          ...f,
          body,
          path,
          snapshot: keepSnapshot ? snapshot ?? f.snapshot : snapshot,
          snapshotNote,
          busy: false,
        };
      });
    } catch (e) {
      setForm((f) => (f ? { ...f, busy: false, error: "读取剪贴板失败：" + String(e) } : f));
    }
  }

  async function saveForm() {
    if (!form || form.busy) return;
    const body = form.body;
    const path = form.path.trim();
    if (!body.trim() && !path) {
      setForm({ ...form, error: "请先粘贴或输入正文" });
      return;
    }
    setForm({ ...form, busy: true, error: "" });
    try {
      let snapshot = form.snapshot;
      let warning = "";
      if (path && snapshot === undefined) {
        try {
          snapshot = await invoke<string>("read_source", { path });
        } catch (e) {
          // 路径写错或文件不在了：正文照常保存，只是没有快照
          warning = "原文件读不到，正文已保存但没有快照：" + String(e);
        }
      }
      const firstLine = body
        .split("\n")
        .map((l) => l.replace(/^#+\s*/, "").trim())
        .find(Boolean);
      const fallback = firstLine || path.split(/[\\/]/).pop() || "";
      const title = form.title.trim() || fallback.slice(0, 64) || "未命名交接";
      const projectLabel = rows.find((r) => r.project.id === form.project)?.path ?? "";
      const doc: Doc = {
        id: crypto.randomUUID(),
        title,
        body,
        project: form.project,
        name: projectLabel,
        time: Date.now(),
        kind: "交接",
      };
      if (path) doc.path = path;
      if (snapshot !== undefined) doc.snapshot = snapshot;

      await invoke("save_record", { doc });
      setForm(null);
      setMode("handoff");
      if (doc.project !== selectedProject) setSelectedProject(doc.project);
      cancelHover();
      setLockedKey("doc:" + doc.id);
      setPreviewKey("doc:" + doc.id);
      setExpanded(false);
      setNotice(warning || "已保存");
      await refreshDocs();
    } catch (e) {
      setForm((f) => (f ? { ...f, busy: false, error: "保存失败：" + String(e) } : f));
    }
  }

  function dragWindow(e: RPointerEvent<HTMLElement>) {
    if (e.button !== 0) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest("button, input, select, textarea, label, a")) return;
    void invoke("start_window_drag").catch(() => {});
  }

  // ---------- 派生文本 ----------

  const docBody = (item: PeekItem) => {
    let text = item.body;
    if (item.snapshot !== undefined) {
      text += (text ? "\n\n---\n\n" : "") + "## 保存时的快照\n\n" + item.snapshot;
    }
    return text;
  };

  const liveReady = !!current && !!live && live.key === current.key;
  const contentText = current
    ? current.localNote
      ? liveReady && live?.text !== undefined
        ? live.text
        : ""
      : docBody(current)
    : "";
  const loading = !!current?.localNote && (!liveReady || (live?.text === undefined && !live?.error));
  const liveError = current?.localNote && liveReady ? live?.error : undefined;

  // 目录类记录：path 缺省时用正文作为路径
  const currentPath = current
    ? current.kind === "目录"
      ? (current.path || current.body.trim()).split("\n")[0].trim()
      : current.path
    : "";

  const meta = current
    ? [
        current.projectLabel,
        current.kind,
        current.time
          ? new Date(current.time).toLocaleString("zh-CN", { hour12: false })
          : current.date,
      ]
        .filter(Boolean)
        .join(" · ")
    : "";

  // ---------- 项目下拉选项 ----------

  const knownIds = new Set(rows.map((r) => r.project.id));
  const extraNames = new Map<string, string>();
  for (const d of docs) {
    if (d.project && !knownIds.has(d.project) && !extraNames.has(d.project)) {
      extraNames.set(d.project, (d.name || d.project) + " · 原项目已移除");
    }
  }
  const projectOptions = (
    <>
      {rows.map((r) => (
        <option key={r.project.id} value={r.project.id}>
          {r.path}
        </option>
      ))}
      {Array.from(extraNames, ([id, label]) => (
        <option key={id} value={id}>
          {label}
        </option>
      ))}
      <option value="">未归类</option>
    </>
  );

  const faultList = [faults.projects, faults.docs].filter((s): s is string => Boolean(s));

  const itemButton = (it: PeekItem) => {
    const active = activeKey === it.key;
    return (
      <button
        type="button"
        key={it.key}
        className={"peek-item" + (active ? " active" : "")}
        title={it.path ?? it.title}
        onPointerEnter={() => hoverItem(it.key)}
        onPointerLeave={cancelHover}
        onClick={() => lockItem(it.key)}
      >
        <span className="peek-item-title">{it.title}</span>
        <small className="peek-item-sub">
          {it.kind}
          {it.date ? " · " + it.date : ""}
        </small>
      </button>
    );
  };

  return (
    <div className="peek-shell">
      <header className="peek-head" onPointerDown={dragWindow}>
        <div className="peek-brand">
          <strong className="peek-title">{mode === "handoff" ? "交接" : "项目资料"}</strong>
          <div className="peek-tabs" role="tablist" aria-label="浮窗模式">
            <button
              type="button"
              role="tab"
              aria-selected={mode === "docs"}
              className={"peek-tab" + (mode === "docs" ? " active" : "")}
              onClick={() => switchMode("docs")}
            >
              项目资料
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === "handoff"}
              className={"peek-tab" + (mode === "handoff" ? " active" : "")}
              onClick={() => switchMode("handoff")}
            >
              交接
            </button>
          </div>
        </div>
        <div className="peek-head-right">
          <span className="peek-proj-label">项目</span>
          <select
            className="ui-select peek-proj"
            value={selectedProject}
            aria-label="浏览项目"
            onChange={(e) => {
              setSelectedProject(e.target.value);
              clearPreview();
            }}
          >
            {projectOptions}
          </select>
          <button
            type="button"
            className="ui-btn sm ghost peek-close"
            onClick={() => {
              void invoke("hide_aux_window").catch(() => {});
            }}
          >
            关闭 ×
          </button>
        </div>
      </header>

      <div className="peek-body">
        <aside
          className="peek-dir"
          onPointerLeave={() => {
            cancelHover();
            if (!lockedRef.current) setPreviewKey(null);
          }}
        >
          {mode === "handoff" && (
            <button type="button" className="ui-btn sm primary peek-new" onClick={openForm}>
              ＋ 新建交接
            </button>
          )}
          <input
            className="ui-input peek-search"
            type="search"
            placeholder="搜索本项目的资料与交接"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <div className="peek-list ui-scroll">
            {items.length === 0 ? (
              <div className="ui-empty peek-dir-empty">
                {query.trim()
                  ? "没有匹配的资料"
                  : mode === "handoff"
                    ? "本项目暂无交接记录 · 点上方「＋ 新建交接」"
                    : "本项目暂无资料记录"}
              </div>
            ) : mode === "docs" ? (
              groups.map(([kind, groupItems]) => (
                <div key={kind} className="peek-group-wrap">
                  <div className="peek-group">
                    {kind} <span>{groupItems.length}</span>
                  </div>
                  {groupItems.map(itemButton)}
                </div>
              ))
            ) : (
              items.map(itemButton)
            )}
          </div>
        </aside>

        <main className={"peek-view" + (expanded ? " reading" : "")}>
          {faultList.length > 0 && (
            <div className="ui-notice error peek-fault">
              <span>{faultList.join(" · ")}</span>
              <button
                type="button"
                className="ui-btn sm"
                onClick={() => {
                  void refreshDocs();
                  void refreshProjects();
                }}
              >
                重试
              </button>
            </div>
          )}

          {form ? (
            <form
              className="peek-form"
              onSubmit={(e) => {
                e.preventDefault();
                void saveForm();
              }}
            >
              <div className="peek-form-head">
                <h2>新建交接</h2>
                <button type="button" className="ui-btn sm ghost" onClick={() => setForm(null)}>
                  返回
                </button>
              </div>
              <div className="peek-form-row">
                <label className="ui-field peek-proj-field">
                  <span>所属项目</span>
                  <select
                    className="ui-select"
                    value={form.project}
                    onChange={(e) =>
                      setForm((f) => (f ? { ...f, project: e.target.value } : f))
                    }
                  >
                    {projectOptions}
                  </select>
                </label>
                <label className="ui-field peek-grow">
                  <span>标题</span>
                  <input
                    className="ui-input"
                    placeholder="留空时用正文首行"
                    value={form.title}
                    onChange={(e) => setForm((f) => (f ? { ...f, title: e.target.value } : f))}
                  />
                </label>
              </div>
              <label className="ui-field peek-grow peek-body-field">
                <span>正文（AI 原始回复或交接内容，不包含路径）</span>
                <textarea
                  className="ui-textarea ui-scroll"
                  placeholder="粘贴 AI 回复或交接内容"
                  value={form.body}
                  onChange={(e) => {
                    const body = e.target.value;
                    const found = candidates(body);
                    setForm((f) => {
                      if (!f) return f;
                      const nextPath = f.path && found.includes(f.path) ? f.path : (found[0] ?? "");
                      const changed = nextPath !== f.path;
                      return {
                        ...f,
                        body,
                        path: nextPath,
                        snapshot: changed ? undefined : f.snapshot,
                        snapshotNote: changed ? "" : f.snapshotNote,
                      };
                    });
                  }}
                />
              </label>
              {form.path && (
                <div className="peek-form-snap" title={form.path}>
                  快照关联：{form.path}
                  {form.snapshotNote ? " · " + form.snapshotNote : ""}
                </div>
              )}
              {form.error && <div className="ui-notice error">{form.error}</div>}
              <div className="peek-form-actions">
                <button
                  type="button"
                  className="ui-btn sm"
                  disabled={form.busy}
                  onClick={() => void fillFromClipboard()}
                >
                  从剪贴板
                </button>
                <span className="spacer" />
                <button
                  type="button"
                  className="ui-btn sm ghost"
                  disabled={form.busy}
                  onClick={() => setForm(null)}
                >
                  取消
                </button>
                <button
                  type="submit"
                  className="ui-btn sm primary"
                  disabled={form.busy || (!form.body.trim() && !form.path)}
                >
                  保存
                </button>
              </div>
            </form>
          ) : current ? (
            <>
              <header className="peek-view-head">
                <h2 className="peek-view-title">{current.title}</h2>
                <small className="peek-meta">{meta}</small>
                <div className="peek-actions">
                  <button
                    type="button"
                    className="ui-btn sm primary"
                    disabled={!contentText}
                    onClick={() => void copy(contentText)}
                  >
                    复制内容
                  </button>
                  {currentPath && (
                    <button type="button" className="ui-btn sm" onClick={() => void copy(currentPath, "路径")}>
                      复制路径
                    </button>
                  )}
                  {currentPath && (
                    <button type="button" className="ui-btn sm" onClick={() => reveal(currentPath)}>
                      打开原文
                    </button>
                  )}
                  <button
                    type="button"
                    className="ui-btn sm ghost"
                    onClick={() => setExpanded((v) => !v)}
                  >
                    {expanded ? "退出展开" : "展开阅读"}
                  </button>
                </div>
              </header>
              {current.kind === "链接" && (
                <div className="ui-notice peek-url-bar">
                  网址：<span className="peek-url">{current.body.trim()}</span>
                </div>
              )}
              {liveError ? (
                <div className="ui-notice error">{liveError}</div>
              ) : loading ? (
                <p className="ui-empty peek-loading">正在读取…</p>
              ) : (
                <Markdown body={contentText} />
              )}
            </>
          ) : (
            <div className="ui-empty peek-empty">
              把鼠标移到左侧条目上可预览，单击锁定；Esc 退出预览
            </div>
          )}
        </main>
      </div>

      {notice && <span className="peek-hint">{notice}</span>}
    </div>
  );
}
