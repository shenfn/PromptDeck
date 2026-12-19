import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from "react";
import type { EditorView } from "@codemirror/view";
import { createEditor, type CmEditor, type CmSel } from "./cmEditor";
import type { Note, NoteAsset, Project } from "./types";
import {
  assetUrl,
  blankNote,
  cachedAsset,
  conflictRevision,
  deleteNote,
  isBlank,
  isConflict,
  listNotes,
  onNotesChanged,
  saveAsset,
  saveNote,
} from "./noteStore";
import {
  assetIdsIn,
  clampSel,
  ensureTaskMarkers,
  indentSelection,
  insertAt,
  markdownImage,
  parseTaskLine,
  plainText,
  splitDataUrl,
  stripTaskMarkers,
  summaryOf,
  toggleLinePrefix,
  toRichHtml,
  wrapSelection,
  type EditState,
} from "./noteText";
import { getDraggedClip, onNoteCommand, setDraggedClip, type InsertCommand } from "./noteBus";
import { makeTaskId } from "./todoStore";

export type EditorRequest =
  | { kind: "note"; id: string }
  | { kind: "blank"; project?: string; originProject?: string; source?: string }
  | { kind: "resume"; originProject?: string; source?: string };

export type RevealTarget = { noteId: string; line: number; key: number };

export type NoteEditorProps = {
  request: EditorRequest & { key: number };
  reveal?: RevealTarget | null;
  projects?: Project[];
  onNoteChange?: (note: Note | null) => void;
  onStatusChange?: (status: string) => void;
  compact?: boolean;
};

const LAST_KEY = "pd-note-last";
const VIEW_KEY = "pd-note-view";
const BLANK_STATUS = "空白草稿 · 开始写后自动保存";
const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);
const SAVE_DEBOUNCE_MS = 600;
const TYPE_COALESCE_MS = 400;
const MAX_UNDO = 100;
const MAX_VIEWS = 50;

type Sel = { start: number; end: number };
type View = Sel & { scrollTop: number };
type Snapshot = { body: string; start: number; end: number };
type PendingSel = Sel & { focus?: boolean; scrollTop?: number; center?: boolean };
type CmHandlers = {
  docChange: (v: string) => void;
  selection: (s: CmSel) => void;
  key: (e: KeyboardEvent, view: EditorView) => boolean;
  paste: (e: ClipboardEvent) => boolean;
  compositionStart: () => void;
  compositionEnd: () => void;
  focus: () => void;
  blur: () => void;
};

function hhmm(ts: number): string {
  const d = new Date(ts);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

function statusOf(note: Note): string {
  if (note.revision === 0 && isBlank(note)) return BLANK_STATUS;
  return `已保存 · ${hhmm(note.updatedAt)}`;
}

function errText(e: unknown): string {
  if (typeof e === "string") return e;
  if (e && typeof e === "object" && "message" in e) {
    const msg = (e as { message?: unknown }).message;
    if (typeof msg === "string" && msg) return msg;
  }
  return String(e);
}

function clampNum(v: number, lo: number, hi: number): number {
  const n = Number.isFinite(v) ? v : lo;
  return Math.max(lo, Math.min(hi, n));
}

function readViews(): Record<string, View> {
  try {
    const raw = localStorage.getItem(VIEW_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    if (parsed && typeof parsed === "object") return parsed as Record<string, View>;
  } catch {
    /* 忽略损坏的本地记录 */
  }
  return {};
}

function writeView(id: string, view: View) {
  if (!id) return;
  const views = readViews();
  delete views[id];
  views[id] = view;
  const keys = Object.keys(views);
  while (keys.length > MAX_VIEWS) {
    const oldest = keys.shift();
    if (oldest) delete views[oldest];
  }
  try {
    localStorage.setItem(VIEW_KEY, JSON.stringify(views));
  } catch {
    /* 存储满了也不影响编辑 */
  }
}

/** 第 line 行（从 0 开始）首字符在正文中的位置 */
function lineStart(body: string, line: number): number {
  const lines = body.split("\n");
  let pos = 0;
  for (let i = 0; i < Math.min(line, lines.length); i++) pos += lines[i].length + 1;
  return Math.min(pos, body.length);
}

/**
 * 保存前补任务标记会在若干行尾插入隐形内容，这里把光标/选区位置换算到新正文里
 * 行数不变，所以按行对齐即可
 */
function shiftAfterMarkers(oldBody: string, newBody: string, pos: number): number {
  if (oldBody === newBody) return pos;
  const oLines = oldBody.split("\n");
  const nLines = newBody.split("\n");
  let oStart = 0;
  let nStart = 0;
  for (let i = 0; i < oLines.length && i < nLines.length; i++) {
    const oEnd = oStart + oLines[i].length;
    if (pos <= oEnd) return Math.min(nStart + (pos - oStart), nStart + nLines[i].length);
    oStart = oEnd + 1;
    nStart += nLines[i].length + 1;
  }
  return clampNum(pos + (newBody.length - oldBody.length), 0, newBody.length);
}

function addAsset(list: NoteAsset[], asset: NoteAsset): NoteAsset[] {
  const idx = list.findIndex((a) => a.id === asset.id);
  if (idx < 0) return [...list, asset];
  const next = list.slice();
  next[idx] = asset;
  return next;
}

function readImageFile(file: File): Promise<{ mime: string; base64: string }> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("读取图片失败"));
    reader.onload = () => {
      const parsed = splitDataUrl(String(reader.result ?? ""));
      if (parsed) resolve(parsed);
      else reject(new Error("图片数据格式错误"));
    };
    reader.readAsDataURL(file);
  });
}

// ---------- 预览渲染（React 节点，不使用 innerHTML） ----------

function AssetImage({ id, alt }: { id: string; alt: string }) {
  const [url, setUrl] = useState<string | null>(() => cachedAsset(id) ?? null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const hit = cachedAsset(id);
    if (hit) {
      setUrl(hit);
      setFailed(false);
      return;
    }
    let alive = true;
    assetUrl(id)
      .then((u) => {
        if (alive) {
          setUrl(u);
          setFailed(false);
        }
      })
      .catch(() => {
        if (alive) setFailed(true);
      });
    return () => {
      alive = false;
    };
  }, [id]);
  if (failed) return <span className="note-img-missing">图片不可用</span>;
  if (!url) return <span className="note-img-loading">图片载入中…</span>;
  return <img className="note-img" src={url} alt={alt} />;
}

const INLINE_RE = /!\[([^\]]*)\]\(note-asset:\/\/([0-9a-fA-F-]{36})\)|\*\*([^*\n]+)\*\*|`([^`\n]+)`/g;

function pushText(out: ReactNode[], text: string, keyBase: string) {
  const parts = text.split("\n");
  parts.forEach((part, i) => {
    if (i > 0) out.push(<br key={`${keyBase}-br${i}`} />);
    if (part) out.push(part);
  });
}

function inlineNodes(text: string, keyBase: string): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  let n = 0;
  for (const m of text.matchAll(INLINE_RE)) {
    const at = m.index ?? 0;
    if (at > last) pushText(out, text.slice(last, at), `${keyBase}-t${n}`);
    if (m[2]) out.push(<AssetImage key={`${keyBase}-i${n}`} id={m[2]} alt={m[1] || "图片"} />);
    else if (m[3] != null) out.push(<strong key={`${keyBase}-b${n}`}>{m[3]}</strong>);
    else if (m[4] != null) out.push(<code key={`${keyBase}-c${n}`}>{m[4]}</code>);
    last = at + m[0].length;
    n++;
  }
  if (last < text.length) pushText(out, text.slice(last), `${keyBase}-t${n}`);
  return out;
}

const LIST_RE = /^(\s*)(?:[-*+]|\d+\.)\s+/;
const ORDERED_RE = /^\s*\d+\.\s+/;
const HEADING_RE = /^\s*(#{1,6})\s+(.*)$/;
const QUOTE_RE = /^\s*>\s?/;
const FENCE_RE = /^\s*```/;

/**
 * 解析一个列表块，支持嵌套（靠行首空格数判断层级）。
 * 参考 Obsidian：子列表缩进，并用竖线引导；待办渲染成方框。
 */
function parseListBlock(
  lines: string[],
  from: number,
  keyStart: number,
): { node: ReactNode; next: number; key: number } {
  let k = keyStart;
  const baseIndent = (LIST_RE.exec(lines[from])?.[1] ?? "").length;

  // 逐行收集属于本层的条目，遇到更深缩进就递归成子列表
  type Entry = { text: string; task: ReturnType<typeof parseTaskLine>; ordered: boolean; children: string[] };
  const entries: Entry[] = [];
  let i = from;
  while (i < lines.length) {
    const line = lines[i];
    const m = LIST_RE.exec(line);
    if (!m) break;
    const indent = m[1].length;
    if (indent < baseIndent) break;
    if (indent > baseIndent) {
      // 更深缩进的行归到上一个条目的 children，交给递归处理
      if (entries.length) entries[entries.length - 1].children.push(line);
      i++;
      continue;
    }
    // 同层：新条目
    const body = line.slice(m[0].length);
    const task = parseTaskLine(line);
    entries.push({
      text: task ? task.text : body,
      task,
      ordered: ORDERED_RE.test(line),
      children: [],
    });
    i++;
  }

  const ordered = entries.length ? entries[0].ordered : false;
  const items: ReactNode[] = entries.map((e) => {
    const id = `k${k++}`;
    const kids = e.children.length
      ? (() => {
          const sub = parseListBlock(e.children, 0, k);
          k = sub.key;
          return sub.node;
        })()
      : null;
    if (e.task) {
      return (
        <li className="note-task" key={id}>
          <span className="note-box" aria-hidden="true">{e.task.checked ? "✓" : ""}</span>
          <span className={"note-task-text" + (e.task.checked ? " note-task-done" : "")}>
            {inlineNodes(e.text, id)}
            {kids}
          </span>
        </li>
      );
    }
    return (
      <li key={id}>
        {inlineNodes(e.text, id)}
        {kids}
      </li>
    );
  });

  const key = `k${k++}`;
  return {
    node: ordered ? (
      <ol className="note-list" key={key}>{items}</ol>
    ) : (
      <ul className="note-list" key={key}>{items}</ul>
    ),
    next: i,
    key: k,
  };
}

function renderBlocks(src: string): ReactNode[] {
  const lines = src.split("\n");
  const out: ReactNode[] = [];
  let i = 0;
  let k = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (FENCE_RE.test(line)) {
      const buf: string[] = [];
      i++;
      while (i < lines.length && !FENCE_RE.test(lines[i])) {
        buf.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++;
      out.push(
        <pre className="note-pre" key={`k${k++}`}>
          <code>{buf.join("\n")}</code>
        </pre>,
      );
      continue;
    }
    if (!line.trim()) {
      i++;
      continue;
    }
    const head = HEADING_RE.exec(line);
    if (head) {
      const level = Math.min(3, head[1].length);
      const key = `k${k++}`;
      const inner = inlineNodes(head[2], key);
      if (level === 1) out.push(<h1 key={key}>{inner}</h1>);
      else if (level === 2) out.push(<h2 key={key}>{inner}</h2>);
      else out.push(<h3 key={key}>{inner}</h3>);
      i++;
      continue;
    }
    if (LIST_RE.test(line)) {
      const parsed = parseListBlock(lines, i, k);
      out.push(parsed.node);
      i = parsed.next;
      k = parsed.key;
      continue;
    }
    if (QUOTE_RE.test(line)) {
      const buf: string[] = [];
      while (i < lines.length && QUOTE_RE.test(lines[i])) {
        buf.push(lines[i].replace(QUOTE_RE, ""));
        i++;
      }
      const key = `k${k++}`;
      out.push(<blockquote key={key}>{inlineNodes(buf.join("\n"), key)}</blockquote>);
      continue;
    }
    const buf: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !FENCE_RE.test(lines[i]) &&
      !HEADING_RE.test(lines[i]) &&
      !LIST_RE.test(lines[i]) &&
      !QUOTE_RE.test(lines[i])
    ) {
      buf.push(lines[i]);
      i++;
    }
    const key = `k${k++}`;
    out.push(<p key={key}>{inlineNodes(buf.join("\n"), key)}</p>);
  }
  return out;
}

// ---------- 编辑器 ----------

export default function NoteEditor(props: NoteEditorProps) {
  const propsRef = useRef(props);
  propsRef.current = props;

  const [draft, setDraft] = useState<Note | null>(null);
  const [status, setStatus] = useState("");
  const [conflict, setConflict] = useState<number | null>(null);
  const [preview, setPreview] = useState(false);
  const [viewTick, setViewTick] = useState(0);

  const draftRef = useRef<Note | null>(null);
  const selRef = useRef<Sel>({ start: 0, end: 0 });
  const pendingSelRef = useRef<PendingSel | null>(null);
  const cmRef = useRef<CmEditor | null>(null);
  const cmHostRef = useRef<HTMLDivElement | null>(null);
  const cmHandlersRef = useRef<CmHandlers | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const timerRef = useRef<number | null>(null);
  const savePromiseRef = useRef<Promise<void> | null>(null);
  const dirtyRef = useRef(false);
  const conflictRef = useRef<number | null>(null);
  const pendingExternalRef = useRef(false);
  const undoRef = useRef<Snapshot[]>([]);
  const redoRef = useRef<Snapshot[]>([]);
  const coalesceRef = useRef(false);
  const lastTypeAtRef = useRef(0);
  const composingRef = useRef(false);
  const compBodyRef = useRef("");
  const compSelRef = useRef<Sel>({ start: 0, end: 0 });
  const queueRef = useRef<InsertCommand[]>([]);
  const loadSeqRef = useRef(0);
  const loadingCountRef = useRef(0);
  const revealRef = useRef<RevealTarget | null>(null);

  // ---------- 基础状态工具 ----------

  function updateDraft(patch: Partial<Note>): Note | null {
    const cur = draftRef.current;
    if (!cur) return null;
    const next = { ...cur, ...patch };
    draftRef.current = next;
    setDraft(next);
    return next;
  }

  function syncSel() {
    const cm = cmRef.current;
    if (!cm) return;
    const s = cm.getSelection();
    selRef.current = { start: s.start, end: s.end };
  }

  function rememberView(noteId?: string) {
    const id = noteId ?? draftRef.current?.id ?? "";
    if (!id) return;
    writeView(id, {
      start: selRef.current.start,
      end: selRef.current.end,
      scrollTop: cmRef.current?.scrollTop() ?? 0,
    });
  }

  function applyPendingSel() {
    const ps = pendingSelRef.current;
    const cm = cmRef.current;
    if (!ps || !cm) return;
    pendingSelRef.current = null;
    if (ps.focus) cm.focus();
    const [s, e] = clampSel(cm.getDoc(), ps.start, ps.end);
    selRef.current = { start: s, end: e };
    cm.setSelection(s, e);
    if (ps.scrollTop != null) cm.setScrollTop(ps.scrollTop);
    if (ps.center) cm.scrollToCenter(s);
  }

  /** 把 React 里的正文 / 选区 / 可编辑状态同步进 CodeMirror（只在外部改动时调） */
  function syncEditor() {
    const cm = cmRef.current;
    if (!cm) return;
    const want = draftRef.current?.body ?? "";
    if (cm.getDoc() !== want) {
      const prev = selRef.current;
      cm.setDoc(want);
      if (!pendingSelRef.current) {
        const [s, e] = clampSel(want, prev.start, prev.end);
        selRef.current = { start: s, end: e };
        cm.setSelection(s, e);
      }
    }
    applyPendingSel();
    cm.setEditable(!!draftRef.current);
  }

  // ---------- 保存 ----------

  function clearTimer() {
    if (timerRef.current != null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }

  function scheduleSave() {
    clearTimer();
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      void flush();
    }, SAVE_DEBOUNCE_MS);
  }

  function prepare(cur: Note): Note {
    const marked = ensureTaskMarkers(cur.body, makeTaskId);
    const ids = assetIdsIn(marked.body);
    const known = new Map(cur.assets.map((a) => [a.id, a] as const));
    const assets: NoteAsset[] = ids.map((id) => known.get(id) ?? { id, name: "图片", mime: "image/png" });
    return { ...cur, body: marked.body, assets };
  }

  async function doSave(): Promise<void> {
    for (;;) {
      const cur = draftRef.current;
      if (!cur || conflictRef.current != null || !dirtyRef.current) return;
      if (cur.revision === 0 && isBlank(cur)) {
        dirtyRef.current = false;
        setStatus(BLANK_STATUS);
        return;
      }
      dirtyRef.current = false;
      const prepared = prepare(cur);
      const sameAssets =
        prepared.assets.length === cur.assets.length &&
        prepared.assets.every((a, i) => a.id === cur.assets[i].id && a.name === cur.assets[i].name);
      if (prepared.body !== cur.body) {
        const s = shiftAfterMarkers(cur.body, prepared.body, selRef.current.start);
        const e = shiftAfterMarkers(cur.body, prepared.body, selRef.current.end);
        selRef.current = { start: s, end: e };
        pendingSelRef.current = { start: s, end: e, focus: false };
      }
      if (prepared.body !== cur.body || !sameAssets) {
        updateDraft({ body: prepared.body, assets: prepared.assets });
      }
      setStatus("保存中…");
      try {
        const saved = await saveNote(prepared, prepared.revision);
        const now = draftRef.current;
        if (now && now.id === saved.id) {
          const merged = updateDraft({
            revision: saved.revision,
            updatedAt: saved.updatedAt,
            createdAt: saved.createdAt,
          });
          if (merged) {
            if (!isBlank(merged) && localStorage.getItem(LAST_KEY) !== merged.id) {
              localStorage.setItem(LAST_KEY, merged.id);
            }
            propsRef.current.onNoteChange?.(merged);
          }
        }
        if (!dirtyRef.current) setStatus(`已保存 · ${hhmm(saved.updatedAt)}`);
      } catch (e) {
        if (isConflict(e)) {
          const rev = conflictRevision(e);
          if (!dirtyRef.current) {
            conflictRef.current = null;
            await adoptFromDisk(cur.id);
          } else {
            conflictRef.current = rev;
            setConflict(rev);
          }
          return;
        }
        dirtyRef.current = true;
        setStatus(`保存失败：${errText(e)} 内容还在，继续输入会自动重试`);
        return;
      }
    }
  }

  function startSave(): Promise<void> {
    let p: Promise<void>;
    p = doSave().finally(() => {
      if (savePromiseRef.current === p) savePromiseRef.current = null;
      if (pendingExternalRef.current) {
        pendingExternalRef.current = false;
        void checkExternal();
      }
    });
    savePromiseRef.current = p;
    return p;
  }

  function flush(): Promise<void> {
    clearTimer();
    const inflight = savePromiseRef.current;
    if (inflight) {
      return inflight.then(() => {
        if (dirtyRef.current && conflictRef.current == null && !savePromiseRef.current) return flush();
        return undefined;
      });
    }
    if (!dirtyRef.current || conflictRef.current != null) return Promise.resolve();
    return startSave();
  }

  // ---------- 记录装载 ----------

  function adoptNote(next: Note, keepView = false) {
    const prev = draftRef.current;
    if (prev && prev.id !== next.id) rememberView(prev.id);
    const same = prev?.id === next.id;
    draftRef.current = next;
    setDraft(next);
    dirtyRef.current = false;
    conflictRef.current = null;
    setConflict(null);
    pendingExternalRef.current = false;
    undoRef.current = [];
    redoRef.current = [];
    coalesceRef.current = false;
    lastTypeAtRef.current = 0;
    if (!same) {
      const view = readViews()[next.id];
      const start = clampNum(view?.start ?? next.body.length, 0, next.body.length);
      const end = Math.max(start, clampNum(view?.end ?? start, 0, next.body.length));
      selRef.current = { start, end };
      pendingSelRef.current = { start, end, focus: true, scrollTop: view?.scrollTop ?? 0 };
    } else {
      const [s, e] = clampSel(next.body, selRef.current.start, selRef.current.end);
      selRef.current = { start: s, end: e };
      if (!keepView) pendingSelRef.current = { start: s, end: e, focus: false };
    }
    if (!isBlank(next) && localStorage.getItem(LAST_KEY) !== next.id) localStorage.setItem(LAST_KEY, next.id);
    setStatus(statusOf(next));
    propsRef.current.onNoteChange?.(next);
    const rv = revealRef.current;
    if (rv && rv.noteId === next.id) {
      applyReveal(rv);
      revealRef.current = null;
    }
    setViewTick((t) => t + 1);
    flushQueue();
  }

  async function adoptFromDisk(id: string) {
    let list: Note[] = [];
    try {
      list = await listNotes();
    } catch {
      /* 读取失败时保持内存稿 */
    }
    const cur = draftRef.current;
    if (!cur || cur.id !== id) return;
    const fresh = list.find((n) => n.id === id);
    if (!fresh) {
      if (dirtyRef.current) {
        conflictRef.current = 0;
        setConflict(0);
      } else {
        adoptNote(blankNote(cur.originProject, cur.source));
        setStatus("原记录已删除，已新建草稿");
      }
      return;
    }
    adoptNote(fresh);
  }

  async function checkExternal() {
    const first = draftRef.current;
    if (!first) return;
    let list: Note[];
    try {
      list = await listNotes();
    } catch {
      return;
    }
    const cur = draftRef.current;
    if (!cur || cur.id !== first.id) return;
    const fresh = list.find((n) => n.id === cur.id);
    if (!fresh || fresh.revision <= cur.revision) return;
    if (savePromiseRef.current) {
      pendingExternalRef.current = true;
      return;
    }
    if (dirtyRef.current) {
      conflictRef.current = fresh.revision;
      setConflict(fresh.revision);
      return;
    }
    adoptNote(fresh, true);
  }

  async function loadRequest(req: EditorRequest): Promise<void> {
    const seq = ++loadSeqRef.current;
    clearTimer();
    loadingCountRef.current++;
    try {
      await runLoadRequest(req, seq);
    } finally {
      loadingCountRef.current = Math.max(0, loadingCountRef.current - 1);
      flushQueue();
    }
  }

  async function runLoadRequest(req: EditorRequest, seq: number): Promise<void> {
    await flush();
    if (seq !== loadSeqRef.current) return;

    if (req.kind === "note") {
      let list: Note[] = [];
      try {
        list = await listNotes();
      } catch (e) {
        if (seq === loadSeqRef.current) setStatus("读取记录失败：" + errText(e));
        return;
      }
      if (seq !== loadSeqRef.current) return;
      const found = list.find((n) => n.id === req.id);
      if (found) {
        adoptNote(found);
        return;
      }
      adoptNote(blankNote("", ""));
      setStatus("原记录已删除，已新建草稿");
      return;
    }

    if (req.kind === "blank") {
      const cur = draftRef.current;
      if (cur && cur.revision === 0 && isBlank(cur)) {
        const next = updateDraft({
          project: req.project ?? "",
          originProject: req.originProject ?? cur.originProject,
          source: req.source ?? cur.source,
        });
        dirtyRef.current = false;
        setStatus(BLANK_STATUS);
        if (next) propsRef.current.onNoteChange?.(next);
        return;
      }
      const fresh = blankNote(req.originProject ?? "", req.source ?? "");
      fresh.project = req.project ?? "";
      adoptNote(fresh);
      return;
    }

    // resume：先看上次打开的记录，再看最近更新的记录
    let list: Note[] = [];
    try {
      list = await listNotes();
    } catch (e) {
      if (seq === loadSeqRef.current) setStatus("读取记录失败：" + errText(e));
      return;
    }
    if (seq !== loadSeqRef.current) return;
    const lastId = localStorage.getItem(LAST_KEY) ?? "";
    const target = (lastId && list.find((n) => n.id === lastId)) || list[0] || null;
    if (target) {
      adoptNote(target);
      return;
    }
    const cur = draftRef.current;
    if (cur && cur.revision === 0 && isBlank(cur)) {
      setStatus(BLANK_STATUS);
      return;
    }
    adoptNote(blankNote(req.originProject ?? "", req.source ?? ""));
  }

  // ---------- 撤销 / 重做 ----------

  function pushUndo() {
    const cur = draftRef.current;
    if (!cur) return;
    const stack = undoRef.current;
    stack.push({ body: cur.body, start: selRef.current.start, end: selRef.current.end });
    if (stack.length > MAX_UNDO) stack.shift();
    redoRef.current = [];
    coalesceRef.current = false;
    lastTypeAtRef.current = 0;
  }

  function pushTyping(prevBody: string) {
    const now = Date.now();
    if (!coalesceRef.current || now - lastTypeAtRef.current > TYPE_COALESCE_MS) {
      const stack = undoRef.current;
      stack.push({ body: prevBody, start: selRef.current.start, end: selRef.current.end });
      if (stack.length > MAX_UNDO) stack.shift();
      redoRef.current = [];
    }
    lastTypeAtRef.current = now;
    coalesceRef.current = true;
  }

  function editBody(body: string, sel: Sel, opts: { focus?: boolean; patch?: Partial<Note>; scrollTop?: number } = {}) {
    if (!draftRef.current) return;
    const [s, e] = clampSel(body, sel.start, sel.end);
    selRef.current = { start: s, end: e };
    pendingSelRef.current = { start: s, end: e, focus: opts.focus ?? true, scrollTop: opts.scrollTop };
    updateDraft({ ...(opts.patch ?? {}), body });
    dirtyRef.current = true;
    scheduleSave();
    setViewTick((t) => t + 1);
  }

  function applySnapshot(snap: Snapshot) {
    if (!draftRef.current) return;
    coalesceRef.current = false;
    lastTypeAtRef.current = 0;
    editBody(snap.body, { start: snap.start, end: snap.end }, { focus: true });
  }

  function doUndo() {
    const cur = draftRef.current;
    if (!cur) return;
    const snap = undoRef.current.pop();
    if (!snap) return;
    redoRef.current.push({ body: cur.body, start: selRef.current.start, end: selRef.current.end });
    if (redoRef.current.length > MAX_UNDO) redoRef.current.shift();
    applySnapshot(snap);
  }

  function doRedo() {
    const cur = draftRef.current;
    if (!cur) return;
    const snap = redoRef.current.pop();
    if (!snap) return;
    undoRef.current.push({ body: cur.body, start: selRef.current.start, end: selRef.current.end });
    if (undoRef.current.length > MAX_UNDO) undoRef.current.shift();
    applySnapshot(snap);
  }

  // ---------- 插入 / 工具栏 ----------

  function insertText(text: string) {
    const cur = draftRef.current;
    if (!cur) return;
    pushUndo();
    const state: EditState = { body: cur.body, start: selRef.current.start, end: selRef.current.end };
    const st = insertAt(state, text);
    editBody(st.body, { start: st.start, end: st.end }, { focus: true });
  }

  async function insertImage(mime: string, base64: string, alt?: string) {
    const cur = draftRef.current;
    if (!cur) return;
    const type = mime.toLowerCase();
    if (!IMAGE_TYPES.has(type)) {
      setStatus("只支持 PNG、JPEG、WebP、GIF 图片");
      return;
    }
    setStatus("正在保存图片…");
    try {
      const asset = await saveAsset(cur.id, type, base64);
      const now = draftRef.current;
      if (!now || now.id !== cur.id) return;
      pushUndo();
      const state: EditState = { body: now.body, start: selRef.current.start, end: selRef.current.end };
      const st = insertAt(state, markdownImage(alt ?? "图片", asset.id));
      editBody(
        st.body,
        { start: st.start, end: st.end },
        { focus: true, patch: { assets: addAsset(now.assets, asset) } },
      );
    } catch (e) {
      setStatus("图片保存失败：" + errText(e));
    }
  }

  function applyInsert(cmd: InsertCommand) {
    if (cmd.type === "text") insertText(cmd.text);
    else void insertImage(cmd.mime, cmd.base64, cmd.alt);
  }

  function flushQueue() {
    const q = queueRef.current;
    if (!q.length || !draftRef.current) return;
    queueRef.current = [];
    for (const cmd of q) applyInsert(cmd);
  }

  async function handleImageFile(file: File) {
    const type = (file.type || "").toLowerCase();
    if (!IMAGE_TYPES.has(type)) {
      setStatus("只支持 PNG、JPEG、WebP、GIF 图片");
      return;
    }
    try {
      const parsed = await readImageFile(file);
      await insertImage(IMAGE_TYPES.has(parsed.mime.toLowerCase()) ? parsed.mime : type, parsed.base64, "图片");
    } catch (e) {
      setStatus("图片插入失败：" + errText(e));
    }
  }

  function toolbarPrefix(prefix: string) {
    const cur = draftRef.current;
    if (!cur) return;
    pushUndo();
    const state: EditState = { body: cur.body, start: selRef.current.start, end: selRef.current.end };
    const st = toggleLinePrefix(state, prefix);
    editBody(st.body, { start: st.start, end: st.end }, { focus: true });
  }

  function toolbarBold() {
    const cur = draftRef.current;
    if (!cur) return;
    pushUndo();
    const state: EditState = { body: cur.body, start: selRef.current.start, end: selRef.current.end };
    const st = wrapSelection(state, "**", "**");
    editBody(st.body, { start: st.start, end: st.end }, { focus: true });
  }

  /** 用任意前后记号包住选区（斜体、行内代码等） */
  function toolbarWrap(before: string, after: string) {
    const cur = draftRef.current;
    if (!cur) return;
    pushUndo();
    const state: EditState = { body: cur.body, start: selRef.current.start, end: selRef.current.end };
    const st = wrapSelection(state, before, after);
    editBody(st.body, { start: st.start, end: st.end }, { focus: true });
  }

  function togglePreview() {
    if (!preview) syncSel();
    setPreview((v) => !v);
    if (preview) {
      pendingSelRef.current = { start: selRef.current.start, end: selRef.current.end, focus: true };
      setViewTick((t) => t + 1);
    }
  }

  // ---------- 复制 / 删除 / 归属 ----------

  async function copyPlain() {
    const cur = draftRef.current;
    if (!cur) return;
    try {
      await navigator.clipboard.writeText(plainText(cur.body));
      setStatus("已复制纯文字");
    } catch (e) {
      setStatus("复制失败：" + errText(e));
    }
  }

  async function copyRich() {
    const cur = draftRef.current;
    if (!cur) return;
    const text = plainText(cur.body);
    const ids = assetIdsIn(cur.body);
    await Promise.all(ids.map((id) => (cachedAsset(id) ? Promise.resolve(undefined) : assetUrl(id).catch(() => undefined))));
    const html = toRichHtml(cur.body, (id) => cachedAsset(id));
    try {
      if (typeof ClipboardItem === "undefined" || !navigator.clipboard?.write) throw new Error("unsupported");
      await navigator.clipboard.write([
        new ClipboardItem({
          "text/html": new Blob([html], { type: "text/html" }),
          "text/plain": new Blob([text], { type: "text/plain" }),
        }),
      ]);
      setStatus("已复制图文");
    } catch {
      try {
        await navigator.clipboard.writeText(text);
        setStatus("已复制纯文字（当前环境不支持图文复制）");
      } catch (e) {
        setStatus("复制失败：" + errText(e));
      }
    }
  }

  async function removeCurrent() {
    const cur = draftRef.current;
    if (!cur || cur.revision === 0) return;
    if (!window.confirm("删除这条记录？记录里的图片也会一并清理，删除后无法恢复。")) return;
    clearTimer();
    try {
      await deleteNote(cur.id);
      if (localStorage.getItem(LAST_KEY) === cur.id) localStorage.removeItem(LAST_KEY);
      dirtyRef.current = false;
      await loadRequest({ kind: "resume" });
    } catch (e) {
      setStatus("删除失败：" + errText(e));
    }
  }

  function setOwnership(patch: Partial<Note>) {
    if (!draftRef.current) return;
    updateDraft(patch);
    dirtyRef.current = true;
    void flush();
  }

  async function loadLatest() {
    const cur = draftRef.current;
    if (!cur) return;
    let list: Note[] = [];
    try {
      list = await listNotes();
    } catch (e) {
      setStatus("读取失败：" + errText(e));
      return;
    }
    conflictRef.current = null;
    setConflict(null);
    const fresh = list.find((n) => n.id === cur.id);
    if (!fresh) {
      setStatus("原记录已删除");
      return;
    }
    adoptNote(fresh);
  }

  async function overwriteConflict() {
    const cur = draftRef.current;
    const rev = conflictRef.current;
    if (!cur || rev == null) return;
    const next = { ...cur, revision: rev };
    draftRef.current = next;
    setDraft(next);
    conflictRef.current = null;
    setConflict(null);
    dirtyRef.current = true;
    await flush();
  }

  // ---------- 光标定位（reveal） ----------

  function applyReveal(rv: RevealTarget): boolean {
    const cur = draftRef.current;
    if (!cur || cur.id !== rv.noteId) return false;
    const pos = lineStart(cur.body, rv.line);
    selRef.current = { start: pos, end: pos };
    pendingSelRef.current = { start: pos, end: pos, focus: true, center: true };
    return true;
  }

  // ---------- 输入 / 粘贴 / 拖放 ----------

  function handleDocChange(value: string) {
    const cur = draftRef.current;
    if (!cur) return;
    if (value === cur.body) return;
    if (!composingRef.current) pushTyping(cur.body);
    dirtyRef.current = true;
    updateDraft({ body: value });
    if (value.trim() && localStorage.getItem(LAST_KEY) !== cur.id) localStorage.setItem(LAST_KEY, cur.id);
    scheduleSave();
  }

  /**
   * 返回 true 表示这个按键已处理（CodeMirror 会 preventDefault，不再走浏览器默认行为）。
   * 没处理的键（方向键、普通回车、删除…）直接返回 false，交给浏览器原生行为。
   */
  function handleCmKey(e: KeyboardEvent, view: EditorView): boolean {
    if (e.isComposing || view.composing) return false;

    // Tab / Shift+Tab：缩进与反缩进（不切焦点）
    if (e.key === "Tab" && !e.ctrlKey && !e.metaKey && !e.altKey) {
      const cur = draftRef.current;
      if (!cur) return false;
      const sel = view.state.selection.main;
      pushUndo();
      const st = indentSelection({ body: cur.body, start: sel.from, end: sel.to }, e.shiftKey);
      if (st.body !== cur.body) editBody(st.body, { start: st.start, end: st.end }, { focus: true });
      return true;
    }

    // 回车：在列表 / 待办 / 引用里自动续写标记（空条目时退出列表）
    if (e.key === "Enter" && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
      const cur = draftRef.current;
      if (!cur) return false;
      const sel = view.state.selection.main;
      const s = sel.from;
      // 有选区时按普通回车处理，不插手
      if (sel.from !== sel.to) return false;
      const lineStart = cur.body.lastIndexOf("\n", s - 1) + 1;
      const line = cur.body.slice(lineStart, s);
      // 允许空内容（如刚输入 "- [ ] " 就回车），且兼容自动补的 <!--td:...--> 标记
      const m = /^(\s*)(- \[[ xX]\] |- |\* |\+ |\d+\. |> ?)([\s\S]*)$/.exec(line);
      if (!m) return false;
      const [, pad, marker, rawRest] = m;
      // 去掉自动补的任务 ID 注释后再判断是否为空条目
      const rest = rawRest.replace(/\s*<!--\s*td:[A-Za-z0-9]+\s*-->\s*$/, "").trim();
      pushUndo();
      // 空条目：回车退出列表，把整行清空（含行尾自动补的 <!--td:--> 标记，
      // 否则只删到光标位置会留下一个孤儿标记）
      if (!rest) {
        let lineEnd = cur.body.indexOf("\n", s);
        if (lineEnd < 0) lineEnd = cur.body.length;
        const body = cur.body.slice(0, lineStart) + cur.body.slice(lineEnd);
        editBody(body, { start: lineStart, end: lineStart }, { focus: true });
        return true;
      }
      const nextMarker = /^- \[[ xX]\] $/.test(marker)
        ? "- [ ] "
        : /^\d+\. $/.test(marker)
          ? `${parseInt(marker, 10) + 1}. `
          : marker;
      const insert = "\n" + pad + nextMarker;
      const body = cur.body.slice(0, s) + insert + cur.body.slice(s);
      const caret = s + insert.length;
      editBody(body, { start: caret, end: caret }, { focus: true });
      return true;
    }

    if (!(e.ctrlKey || e.metaKey)) return false;
    const key = e.key.toLowerCase();
    if (key === "z") {
      if (e.shiftKey) doRedo();
      else doUndo();
      return true;
    }
    if (key === "y") {
      doRedo();
      return true;
    }
    // Ctrl+B 粗体 / Ctrl+I 斜体 / Ctrl+E 行内代码
    if (key === "b") {
      toolbarBold();
      return true;
    }
    if (key === "i") {
      toolbarWrap("*", "*");
      return true;
    }
    if (key === "e") {
      toolbarWrap("`", "`");
      return true;
    }
    return false;
  }

  function handleCompositionStart() {
    composingRef.current = true;
    compBodyRef.current = draftRef.current?.body ?? "";
    compSelRef.current = { start: selRef.current.start, end: selRef.current.end };
  }

  function handleCompositionEnd() {
    composingRef.current = false;
    const cur = draftRef.current;
    if (cur && compBodyRef.current !== cur.body) {
      const stack = undoRef.current;
      stack.push({
        body: compBodyRef.current,
        start: compSelRef.current.start,
        end: compSelRef.current.end,
      });
      if (stack.length > MAX_UNDO) stack.shift();
      redoRef.current = [];
    }
    coalesceRef.current = false;
    lastTypeAtRef.current = 0;
    syncSel();
  }

  function handleCmPaste(e: ClipboardEvent): boolean {
    const data = e.clipboardData;
    if (!data) return false;
    let imageFile: File | null = null;
    for (const item of Array.from(data.items ?? [])) {
      if (item.kind === "file" && item.type.startsWith("image/")) {
        const f = item.getAsFile();
        if (f) {
          imageFile = f;
          break;
        }
      }
    }
    if (!imageFile) {
      for (const f of Array.from(data.files ?? [])) {
        if ((f.type || "").toLowerCase().startsWith("image/")) {
          imageFile = f;
          break;
        }
      }
    }
    if (imageFile) {
      e.preventDefault();
      void handleImageFile(imageFile);
      return true;
    }
    const text = data.getData("text/plain");
    if (text) {
      e.preventDefault();
      insertText(text);
      return true;
    }
    return false;
  }

  function handleDrop(e: DragEvent<HTMLDivElement>) {
    const data = e.dataTransfer;
    const clip = getDraggedClip();
    const files = data?.files ? Array.from(data.files) : [];
    e.preventDefault();
    if (files.length) {
      const img = files.find((f) => (f.type || "").toLowerCase().startsWith("image/"));
      if (img) {
        setDraggedClip(null);
        void handleImageFile(img);
        return;
      }
    }
    if (clip) {
      setDraggedClip(null);
      applyInsert(clip);
      return;
    }
    const text = data?.getData("text/plain") ?? "";
    if (text) insertText(text);
  }

  // ---------- 副作用 ----------

  useEffect(() => {
    props.onStatusChange?.(status);
  }, [status]);

  useEffect(() => {
    void loadRequest(props.request);
    // 只在切换请求时重载
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.request.key]);

  useEffect(() => {
    revealRef.current = props.reveal ?? null;
    const rv = props.reveal ?? null;
    if (!rv) return;
    if (applyReveal(rv)) {
      revealRef.current = null;
      setViewTick((t) => t + 1);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.reveal?.key]);

  // CodeMirror 实例的生命周期：切到预览时销毁，切回编辑时重建
  useLayoutEffect(() => {
    const host = cmHostRef.current;
    if (preview || !host) return;
    const cm = createEditor(host, {
      doc: draftRef.current?.body ?? "",
      placeholder: "想到什么，先写下来…",
      editable: !!draftRef.current,
      onChange: (v) => cmHandlersRef.current?.docChange(v),
      onSelection: (s) => cmHandlersRef.current?.selection(s),
      onKey: (e, v) => cmHandlersRef.current?.key(e, v) ?? false,
      onPaste: (e) => cmHandlersRef.current?.paste(e) ?? false,
      onCompositionStart: () => cmHandlersRef.current?.compositionStart(),
      onCompositionEnd: () => cmHandlersRef.current?.compositionEnd(),
      onFocus: () => cmHandlersRef.current?.focus(),
      onBlur: () => cmHandlersRef.current?.blur(),
    });
    cmRef.current = cm;
    return () => {
      cmRef.current = null;
      cm.destroy();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [preview]);

  // 正文 / 选区变了：外部改动写进 CodeMirror（用户敲键盘的不走这里，由 updateListener 反向同步）
  useLayoutEffect(() => {
    syncEditor();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft?.body, draft?.id, preview, viewTick]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        void flush();
      }
    };
    const onWinBlur = () => {
      rememberView();
      void flush();
    };
    const onUnload = () => {
      rememberView();
      void flush();
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("blur", onWinBlur);
    window.addEventListener("beforeunload", onUnload);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("blur", onWinBlur);
      window.removeEventListener("beforeunload", onUnload);
      rememberView();
      clearTimer();
      void flush();
      propsRef.current.onNoteChange?.(null);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(
    () =>
      onNotesChanged((id) => {
        const cur = draftRef.current;
        if (!cur) return;
        if (id && id !== cur.id) return;
        void checkExternal();
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  useEffect(
    () =>
      onNoteCommand((cmd) => {
        if (cmd.type === "new-note") return;
        if (!draftRef.current || loadingCountRef.current > 0) {
          queueRef.current.push(cmd);
          return;
        }
        applyInsert(cmd);
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  cmHandlersRef.current = {
    docChange: handleDocChange,
    selection: (s) => {
      selRef.current = { start: s.start, end: s.end };
    },
    key: handleCmKey,
    paste: handleCmPaste,
    compositionStart: handleCompositionStart,
    compositionEnd: handleCompositionEnd,
    focus: syncSel,
    blur: () => {
      syncSel();
      rememberView();
      void flush();
    },
  };

  // ---------- 渲染 ----------

  const body = draft?.body ?? "";
  const summary = useMemo(() => summaryOf(body), [body]);
  const chars = useMemo(() => plainText(body).replace(/\s+/g, "").length, [body]);

  const keepFocus = (e: ReactMouseEvent) => e.preventDefault();

  const projectName = (id: string): string => {
    if (!id) return "";
    const hit = (props.projects ?? []).find((p) => p.id === id);
    return hit ? hit.name : "原项目已移除";
  };

  let own: ReactNode = null;
  if (draft) {
    if (draft.project) {
      own = (
        <span className="note-own">
          <span className="note-own-tag" title={draft.project}>
            属于 {projectName(draft.project)}
          </span>
          <button className="ui-btn" type="button" onMouseDown={keepFocus} onClick={() => setOwnership({ project: "" })}>
            取消归属
          </button>
        </span>
      );
    } else if (draft.originProject) {
      const origin = draft.originProject;
      own = (
        <span className="note-own">
          <span className="note-own-tag" title={origin}>
            建议归属 · {projectName(origin)}
          </span>
          <button className="ui-btn" type="button" onMouseDown={keepFocus} onClick={() => setOwnership({ project: origin })}>
            关联
          </button>
          <button
            className="ui-btn ghost"
            type="button"
            onMouseDown={keepFocus}
            onClick={() => setOwnership({ originProject: "" })}
          >
            忽略
          </button>
        </span>
      );
    }
  }

  return (
    <div
      className={`note-editor${props.compact ? " compact" : ""}`}
      onDrop={handleDrop}
      onDragOver={(e) => e.preventDefault()}
    >
      <div className="note-tools" role="toolbar" aria-label="编辑工具">
        {!preview && (
          <>
            <button className="ui-btn" type="button" title="标题" onMouseDown={keepFocus} onClick={() => toolbarPrefix("## ")}>
              标题
            </button>
            <button className="ui-btn" type="button" title="列表" onMouseDown={keepFocus} onClick={() => toolbarPrefix("- ")}>
              列表
            </button>
            <button
              className="ui-btn"
              type="button"
              title="待办"
              onMouseDown={keepFocus}
              onClick={() => toolbarPrefix("- [ ] ")}
            >
              待办
            </button>
            <button className="ui-btn" type="button" title="粗体 (Ctrl+B)" onMouseDown={keepFocus} onClick={toolbarBold}>
              粗体
            </button>
            <button className="ui-btn" type="button" title="斜体 (Ctrl+I)" onMouseDown={keepFocus} onClick={() => toolbarWrap("*", "*")}>
              斜体
            </button>
            <button className="ui-btn" type="button" title="行内代码 (Ctrl+E)" onMouseDown={keepFocus} onClick={() => toolbarWrap("`", "`")}>
              代码
            </button>
            <button className="ui-btn" type="button" title="引用" onMouseDown={keepFocus} onClick={() => toolbarPrefix("> ")}>
              引用
            </button>
            <button className="ui-btn" type="button" title="分割线" onMouseDown={keepFocus} onClick={() => toolbarWrap("\n---\n", "")}>
              分割线
            </button>
            <button
              className="ui-btn"
              type="button"
              title="插入图片"
              onMouseDown={keepFocus}
              onClick={() => fileRef.current?.click()}
            >
              图片
            </button>
          </>
        )}
        <button
          className="ui-btn"
          type="button"
          aria-pressed={preview}
          title={preview ? "切回编辑" : "预览效果"}
          onMouseDown={keepFocus}
          onClick={togglePreview}
        >
          {preview ? "编辑" : "预览"}
        </button>
        <button className="ui-btn" type="button" onMouseDown={keepFocus} onClick={() => void copyPlain()}>
          复制正文
        </button>
        <button className="ui-btn" type="button" onMouseDown={keepFocus} onClick={() => void copyRich()}>
          复制图文
        </button>
        {(draft?.revision ?? 0) > 0 && (
          <button className="ui-btn danger" type="button" onMouseDown={keepFocus} onClick={() => void removeCurrent()}>
            删除
          </button>
        )}
        <input
          ref={fileRef}
          className="note-file"
          type="file"
          accept="image/*"
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            if (f) void handleImageFile(f);
          }}
        />
      </div>

      {conflict != null && (
        <div className="note-conflict" role="alert">
          <span>这份记录刚在别处更新过（磁盘版本 v{conflict}）</span>
          <button className="ui-btn" type="button" onMouseDown={keepFocus} onClick={() => void loadLatest()}>
            载入最新版本
          </button>
          <button className="ui-btn primary" type="button" onMouseDown={keepFocus} onClick={() => void overwriteConflict()}>
            用我的覆盖保存
          </button>
        </div>
      )}

      <div className="note-main">
        {preview ? (
          <div className="note-preview" role="document">
            {body.trim() ? renderBlocks(stripTaskMarkers(body)) : <div className="note-preview-empty">还没有内容</div>}
          </div>
        ) : (
          <div ref={cmHostRef} className={`note-text-cm${draft ? "" : " is-disabled"}`} />
        )}
      </div>

      <div className="note-bar">
        <span className="note-bar-sum" title={summary}>
          {summary}
        </span>
        <span className="note-bar-meta">
          {chars} 字 · {status || "…"}
        </span>
        {own}
      </div>
    </div>
  );
}
