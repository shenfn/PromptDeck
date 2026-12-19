import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Note, Project, Todo } from "./types";
import { isConflict, listNotes, onNotesChanged } from "./noteStore";
import { plainText, summaryOf } from "./noteText";
import {
  addTodo,
  collectNoteTasks,
  loadTodos,
  onTodosChanged,
  removeTodo,
  toggleNoteTask,
  updateTodo,
  type NoteTaskRow,
} from "./todoStore";
import { loadDocs, type Doc } from "./Handoff";
import { projectTree } from "./projectTree";
import NoteEditor, { type EditorRequest, type RevealTarget } from "./NoteEditor";
import { art } from "./landscape";
import "./workbench.css";

export type WorkbenchProps = {
  projects: Project[];
  activeProject?: string;
  /** 打开浮动随手记窗口（可指定记录） */
  onOpenNoteWindow: (noteId?: string) => void;
  /** 打开交接浮窗 */
  onOpenHandoff: () => void;
  /** 进入项目主页（只浏览，不切换当前项目） */
  onBrowseProject: (id: string) => void;
  /** 切换全局当前项目 */
  onActivateProject: (id: string) => Promise<void>;
  /** 去项目设置页 */
  onOpenManagerSettings: () => void;
  /** name==="todo" 时聚焦待办新增输入框 */
  focusSection?: { name: string; key: number } | null;
};

type Faults = { notes?: string; docs?: string; todos?: string };
type TreeRow = ReturnType<typeof projectTree>[number];
type EditorState = { request: EditorRequest & { key: number }; reveal: RevealTarget | null };

function timeLabel(time: number): string {
  const d = new Date(time);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) {
    return d.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" });
  }
  return d.toLocaleDateString("zh-CN", { month: "numeric", day: "numeric" });
}

/** 续写卡片正文预览：保留换行，最多约 140 字 */
function notePreview(note: Note): string {
  const text = plainText(note.body).trim();
  if (!text) return note.assets.length ? "图片记录" : "";
  return text.length > 140 ? text.slice(0, 140) + "…" : text;
}

export default function Workbench(props: WorkbenchProps) {
  const {
    projects,
    activeProject,
    onOpenNoteWindow,
    onOpenHandoff,
    onBrowseProject,
    onActivateProject,
    onOpenManagerSettings,
    focusSection,
  } = props;

  const rows = useMemo(() => projectTree(projects), [projects]);
  const activeIndex = rows.findIndex((r) => r.project.id === activeProject);
  const heroIndex = Math.max(0, activeIndex);

  // 工作台浏览范围：默认跟随当前项目；选「全部项目」时看全部
  const [scopeAll, setScopeAll] = useState(false);
  const scopeProject = scopeAll ? "" : activeProject ?? "";
  const scopeChildren = useMemo(
    () => new Set(rows.filter((r) => r.ancestors.includes(scopeProject)).map((r) => r.project.id)),
    [rows, scopeProject],
  );
  const inScope = useCallback(
    (project: string | undefined) => {
      if (scopeAll) return true;
      if (!scopeProject) return !project;
      const id = project ?? "";
      return id === scopeProject || scopeChildren.has(id);
    },
    [scopeAll, scopeProject, scopeChildren],
  );

  const canvasRef = useRef<HTMLCanvasElement>(null);

  const [notes, setNotes] = useState<Note[]>([]);
  const [docs, setDocs] = useState<Doc[]>([]);
  const [todos, setTodos] = useState<Todo[]>([]);
  const [faults, setFaults] = useState<Faults>({});
  const [notice, setNotice] = useState("");

  const [editor, setEditor] = useState<EditorState | null>(null);
  const [activeNote, setActiveNote] = useState<Note | null>(null);
  const editorSeq = useRef(0);

  const dateText = useMemo(
    () => new Date().toLocaleDateString("zh-CN", { month: "long", day: "numeric", weekday: "long" }),
    [],
  );

  // ---------- 数据读取（失败要显示原因，不能显示成空） ----------

  const refreshNotes = useCallback(async () => {
    try {
      setNotes(await listNotes());
      setFaults((f) => (f.notes ? { ...f, notes: undefined } : f));
    } catch (e) {
      setFaults((f) => ({ ...f, notes: "读取随手记录失败：" + String(e) }));
    }
  }, []);

  const refreshDocs = useCallback(async () => {
    try {
      setDocs(await loadDocs());
      setFaults((f) => (f.docs ? { ...f, docs: undefined } : f));
    } catch (e) {
      setFaults((f) => ({ ...f, docs: "读取交接与资料失败：" + String(e) }));
    }
  }, []);

  const refreshTodos = useCallback(async () => {
    try {
      setTodos(await loadTodos());
      setFaults((f) => (f.todos ? { ...f, todos: undefined } : f));
    } catch (e) {
      setFaults((f) => ({ ...f, todos: "读取待办失败：" + String(e) }));
    }
  }, []);

  useEffect(() => {
    void refreshNotes();
    void refreshDocs();
    void refreshTodos();
    const offNotes = onNotesChanged(() => {
      void refreshNotes();
    });
    const offTodos = onTodosChanged(() => {
      void refreshTodos();
    });
    // 重新聚焦只刷新数据，不动草稿、筛选、滚动位置和编辑状态
    const onFocus = () => {
      void refreshNotes();
      void refreshDocs();
      void refreshTodos();
    };
    window.addEventListener("focus", onFocus);
    return () => {
      offNotes();
      offTodos();
      window.removeEventListener("focus", onFocus);
    };
  }, [refreshNotes, refreshDocs, refreshTodos]);

  // 山景 hero：按当前项目在项目树里的序号取景
  useEffect(() => {
    const canvas = canvasRef.current;
    if (canvas) art(canvas, heroIndex);
  }, [heroIndex]);

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(""), 3200);
    return () => clearTimeout(timer);
  }, [notice]);

  // ---------- 内嵌编辑器 ----------

  const writeNew = () => {
    editorSeq.current += 1;
    setEditor({
      request: { kind: "blank", originProject: activeProject, source: "workbench", key: editorSeq.current },
      reveal: null,
    });
    setActiveNote(null);
  };

  const openNote = (noteId: string, line?: number) => {
    editorSeq.current += 1;
    const key = editorSeq.current;
    let reveal: RevealTarget | null = null;
    if (line !== undefined) {
      editorSeq.current += 1;
      reveal = { noteId, line, key: editorSeq.current };
    }
    setEditor({ request: { kind: "note", id: noteId, key }, reveal });
    setActiveNote(null);
  };

  const closeEditor = () => {
    setEditor(null);
    setActiveNote(null);
  };

  // ---------- 项目 / 待办操作 ----------

  const activateProject = async (id: string) => {
    try {
      await onActivateProject(id);
    } catch (e) {
      setNotice("切换当前项目失败：" + String(e));
    }
  };

  const addNewTodo = async (text: string, project: string) => {
    try {
      await addTodo(text, project);
      await refreshTodos();
      return true;
    } catch (e) {
      setNotice("添加待办失败：" + String(e));
      return false;
    }
  };

  const toggleNoteTaskRow = async (row: NoteTaskRow) => {
    const note = notes.find((n) => n.id === row.noteId);
    if (!note) {
      setNotice("原稿已变化，请重试");
      await refreshNotes();
      return;
    }
    try {
      await toggleNoteTask(note, row.id, !row.done);
      await refreshNotes();
    } catch (e) {
      const detail = String(e instanceof Error ? e.message : e).replace(/^Error:\s*/, "");
      setNotice(isConflict(e) ? "原稿已变化，请重试" : "勾选失败：" + detail);
      await refreshNotes();
    }
  };

  const toggleTodoItem = async (todo: Todo) => {
    try {
      await updateTodo(todo.id, { done: !todo.done });
      await refreshTodos();
    } catch (e) {
      setNotice("更新待办失败：" + String(e));
    }
  };

  const deleteTodoItem = async (id: string) => {
    try {
      await removeTodo(id);
      await refreshTodos();
    } catch (e) {
      setNotice("删除待办失败：" + String(e));
    }
  };

  // ---------- 派生视图数据 ----------

  const scopedNotes = useMemo(() => notes.filter((n) => inScope(n.project || n.originProject)), [notes, inScope]);
  const primary = scopedNotes[0];
  const others = scopedNotes.slice(1, 6);
  const primaryText = primary
    ? notePreview(primary) || (primary.assets.length ? "图片记录" : "空白草稿 · 点击续写")
    : "";

  const visibleProjects = useMemo(() => {
    const sorted = [...rows].sort(
      (a, b) => Number(b.project.id === activeProject) - Number(a.project.id === activeProject),
    );
    return sorted.slice(0, 6);
  }, [rows, activeProject]);

  const handoffs = useMemo(
    () => docs.filter((d) => (d.kind ?? "交接") === "交接" && inScope(d.project)).sort((a, b) => b.time - a.time),
    [docs, inScope],
  );

  const docProject = (doc: Doc) =>
    doc.name || rows.find((r) => r.project.id === doc.project)?.project.name || "未归类";

  const faultList = [faults.notes, faults.docs, faults.todos].filter((s): s is string => Boolean(s));

  return (
    <div className="wb">
      <div className="wb-wrap">
        <div className="wb-hero">
          <canvas ref={canvasRef} />
          <small className="wb-date">{dateText}</small>
          <h1>今天的工作台</h1>
          <div className="wb-hero-actions">
            <button type="button" className="wb-solid" onClick={writeNew}>
              ＋ 写一条
            </button>
            <label className="wb-project-pick">
              <span>浏览范围</span>
              <select
                value={scopeAll ? "*" : activeProject ?? ""}
                aria-label="切换浏览范围"
                onChange={(e) => {
                  const id = e.target.value;
                  if (id === "*") {
                    setScopeAll(true);
                    return;
                  }
                  setScopeAll(false);
                  if (id && id !== activeProject) void activateProject(id);
                }}
              >
                <option value="*">全部项目</option>
                {!activeProject && <option value="">未选择项目</option>}
                {activeProject && !rows.some((r) => r.project.id === activeProject) && (
                  <option value={activeProject}>{activeProject}（不在项目列表）</option>
                )}
                {rows.map((r) => (
                  <option key={r.project.id} value={r.project.id}>
                    {r.path}
                  </option>
                ))}
              </select>
            </label>
            <button type="button" onClick={() => onOpenNoteWindow(activeNote?.id ?? scopedNotes[0]?.id)}>
              打开随手记浮窗 ↗
            </button>
          </div>
          <div className="wb-serial">PD / {String(heroIndex + 1).padStart(2, "0")}</div>
        </div>

        {faultList.length > 0 && (
          <div className="ui-notice error wb-fault">
            <span>{faultList.join(" · ")}</span>
            <button
              type="button"
              className="ui-btn sm"
              onClick={() => {
                void refreshNotes();
                void refreshDocs();
                void refreshTodos();
              }}
            >
              重试
            </button>
          </div>
        )}

        {editor && (
          <section className="wb-editor">
            <div className="wb-editor-head">
              <h2>随手记 · 编辑</h2>
              <div className="wb-editor-actions">
                <button type="button" className="ui-btn sm" onClick={() => onOpenNoteWindow(activeNote?.id)}>
                  在浮窗打开 ↗
                </button>
                <button type="button" className="ui-btn sm ghost" onClick={closeEditor}>
                  关闭编辑
                </button>
              </div>
            </div>
            <div className="wb-editor-body">
              <NoteEditor
                request={editor.request}
                reveal={editor.reveal}
                projects={projects}
                onNoteChange={setActiveNote}
              />
            </div>
          </section>
        )}

        <div className="wb-row wb-row-1">
          <section className="wb-sec">
            <div className="wb-sec-head">
              <h2>继续写</h2>
              <button type="button" className="wb-head-btn" onClick={() => onOpenNoteWindow(primary?.id)}>
                打开浮窗 ↗
              </button>
            </div>
            <button
              type="button"
              className={"wb-resume" + (primary ? "" : " is-empty")}
              onClick={() => (primary ? openNote(primary.id) : writeNew())}
            >
              {primary && <small className="wb-resume-kicker">最近记录 · {timeLabel(primary.updatedAt)}</small>}
              <span className="wb-resume-text">{primary ? primaryText : "还没有随手记录 · 点＋写一条开始"}</span>
              <span className="wb-resume-go">{primary ? "继续写 →" : "＋ 写一条 →"}</span>
            </button>
            {others.length > 0 && (
              <div className="wb-others">
                {others.map((n) => (
                  <button type="button" key={n.id} className="wb-rowitem" onClick={() => openNote(n.id)}>
                    <span className="wb-rowitem-main">
                      <strong>{summaryOf(n.body)}</strong>
                      <small>{timeLabel(n.updatedAt)}</small>
                    </span>
                    <em>继续写 ↗</em>
                  </button>
                ))}
              </div>
            )}
          </section>

          <TodoPanel
            notes={scopedNotes}
            todos={todos}
            rows={rows}
            focusKey={focusSection?.name === "todo" ? focusSection.key : undefined}
            onAdd={addNewTodo}
            onToggleNoteTask={toggleNoteTaskRow}
            onToggleTodo={toggleTodoItem}
            onDeleteTodo={deleteTodoItem}
            onOpenNote={openNote}
          />
        </div>

        <div className="wb-row wb-row-2">
          <section className="wb-sec">
            <div className="wb-sec-head">
              <h2>最近项目</h2>
            </div>
            {visibleProjects.length === 0 ? (
              <div className="ui-empty wb-empty">
                <p>还没有项目档案</p>
                <button type="button" className="ui-btn sm" onClick={onOpenManagerSettings}>
                  去项目设置创建
                </button>
              </div>
            ) : (
              <div className="wb-projlist">
                {visibleProjects.map((r) => {
                  const isActive = r.project.id === activeProject;
                  return (
                    <div className="wb-proj" key={r.project.id}>
                      <div className="wb-proj-main">
                        <strong>
                          {r.project.name || "未命名项目"}
                          {isActive && <span className="ui-tag current">● 当前</span>}
                        </strong>
                        <small className="wb-proj-path" title={r.path}>
                          {r.path}
                        </small>
                      </div>
                      <div className="wb-proj-actions">
                        <button type="button" className="ui-btn sm" onClick={() => onBrowseProject(r.project.id)}>
                          进入项目主页
                        </button>
                        {!isActive && (
                          <button
                            type="button"
                            className="ui-btn sm ghost"
                            onClick={() => void activateProject(r.project.id)}
                          >
                            设为当前
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
            <div className="wb-sec-foot">共 {rows.length} 个项目 · 在管理中心项目设置里维护</div>
          </section>

          <section className="wb-sec">
            <div className="wb-sec-head">
              <h2>最近交接</h2>
              {handoffs.length > 0 && <small className="wb-count">{handoffs.length} 份</small>}
            </div>
            {handoffs.length === 0 ? (
              <div className="ui-empty wb-empty">暂无交接记录 · 在交接浮窗里从剪贴板保存或新建</div>
            ) : (
              <div className="wb-doclist">
                {handoffs.slice(0, 4).map((d) => (
                  <button type="button" key={d.id} className="wb-doc" onClick={onOpenHandoff}>
                    <span className="wb-doc-main">
                      <strong>{d.title}</strong>
                      <small>{docProject(d)}</small>
                    </span>
                    <small className="wb-doc-date">{new Date(d.time).toLocaleDateString()}</small>
                  </button>
                ))}
              </div>
            )}
            <div className="wb-sec-foot">
              <button type="button" className="wb-head-btn" onClick={onOpenHandoff}>
                打开交接浮窗 ↗
              </button>
            </div>
          </section>
        </div>
      </div>
      {notice && <span className="wb-hint">{notice}</span>}
    </div>
  );
}

// ---------- 待办面板：随手记复选框任务 + 独立待办 ----------

type TodoRow =
  | { key: string; kind: "note"; done: boolean; text: string; task: NoteTaskRow }
  | { key: string; kind: "todo"; done: boolean; text: string; todo: Todo };

function TodoPanel(props: {
  notes: Note[];
  todos: Todo[];
  rows: TreeRow[];
  focusKey?: number;
  onAdd: (text: string, project: string) => Promise<boolean>;
  onToggleNoteTask: (row: NoteTaskRow) => void;
  onToggleTodo: (todo: Todo) => void;
  onDeleteTodo: (id: string) => Promise<void>;
  onOpenNote: (noteId: string, line: number) => void;
}) {
  const { notes, todos, rows, focusKey, onAdd, onToggleNoteTask, onToggleTodo, onDeleteTodo, onOpenNote } = props;
  const [text, setText] = useState("");
  const [project, setProject] = useState("");
  const [adding, setAdding] = useState(false);
  const [confirmId, setConfirmId] = useState("");
  const [busyId, setBusyId] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (focusKey !== undefined) inputRef.current?.focus();
  }, [focusKey]);

  const noteTasks = useMemo(() => collectNoteTasks(notes, (n) => summaryOf(n.body)), [notes]);

  // 未完成在前：随手记任务按记录更新时间 / 行号顺序，独立待办按创建时间倒序
  const all: TodoRow[] = [
    ...noteTasks.map<TodoRow>((task) => ({
      key: "n:" + task.noteId + ":" + task.id,
      kind: "note",
      done: task.done,
      text: task.text,
      task,
    })),
    ...[...todos]
      .sort((a, b) => b.createdAt - a.createdAt)
      .map<TodoRow>((todo) => ({
        key: "t:" + todo.id,
        kind: "todo",
        done: todo.done,
        text: todo.text,
        todo,
      })),
  ];
  const list = [...all.filter((r) => !r.done), ...all.filter((r) => r.done)];
  const total = all.length;
  const done = all.filter((r) => r.done).length;

  const projectLabel = (id: string) => rows.find((r) => r.project.id === id)?.project.name ?? "原项目已移除";

  async function submit() {
    const value = text.trim();
    if (!value || adding) return;
    setAdding(true);
    const ok = await onAdd(value, project);
    setAdding(false);
    if (ok) {
      setText("");
      inputRef.current?.focus();
    }
  }

  async function confirmDelete(id: string) {
    setBusyId(id);
    await onDeleteTodo(id);
    setBusyId("");
    setConfirmId("");
  }

  return (
    <section className="wb-sec">
      <div className="wb-sec-head">
        <h2>待办</h2>
        <small className="wb-count">
          {done} / {total} 已完成
        </small>
      </div>
      <div className="wb-todo-add">
        <input
          ref={inputRef}
          className="ui-input"
          placeholder="＋ 添加待办，回车确认"
          value={text}
          disabled={adding}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.nativeEvent.isComposing && e.nativeEvent.keyCode !== 229) {
              e.preventDefault();
              void submit();
            }
          }}
        />
        <select
          className="ui-select wb-todo-project"
          value={project}
          aria-label="待办关联项目（可选）"
          onChange={(e) => setProject(e.target.value)}
        >
          <option value="">不关联</option>
          {rows.map((r) => (
            <option key={r.project.id} value={r.project.id}>
              {r.path}
            </option>
          ))}
        </select>
      </div>
      {total === 0 ? (
        <div className="ui-empty wb-empty">
          暂无待办 · 在上方输入框添加，或在随手记里写 <code>- [ ] 任务</code>
        </div>
      ) : (
        <div className="wb-todo-list ui-scroll">
          {list.map((r) =>
            r.kind === "note" ? (
              <div className={"wb-todo" + (r.done ? " done" : "")} key={r.key}>
                <input
                  type="checkbox"
                  checked={r.done}
                  aria-label={"勾选待办：" + r.text}
                  onChange={() => onToggleNoteTask(r.task)}
                />
                <div className="wb-todo-main">
                  <span className="wb-todo-text">{r.text}</span>
                  <span className="wb-todo-sub">
                    来自：{r.task.noteTitle}
                    <button
                      type="button"
                      className="wb-linkbtn"
                      onClick={() => onOpenNote(r.task.noteId, r.task.line)}
                    >
                      回到原稿
                    </button>
                  </span>
                </div>
              </div>
            ) : (
              <div className={"wb-todo" + (r.done ? " done" : "")} key={r.key}>
                <input
                  type="checkbox"
                  checked={r.done}
                  aria-label={"勾选待办：" + r.text}
                  onChange={() => onToggleTodo(r.todo)}
                />
                <div className="wb-todo-main">
                  <span className="wb-todo-text">{r.text}</span>
                  {r.todo.project && (
                    <span className="wb-todo-sub">
                      <span className="ui-tag">{projectLabel(r.todo.project)}</span>
                    </span>
                  )}
                </div>
                <div className="wb-todo-actions">
                  {confirmId === r.todo.id ? (
                    <>
                      <button
                        type="button"
                        className="ui-btn sm danger"
                        disabled={busyId === r.todo.id}
                        onClick={() => void confirmDelete(r.todo.id)}
                      >
                        确认删除
                      </button>
                      <button type="button" className="ui-btn sm ghost" onClick={() => setConfirmId("")}>
                        取消
                      </button>
                    </>
                  ) : (
                    <button type="button" className="ui-btn sm ghost" onClick={() => setConfirmId(r.todo.id)}>
                      删除
                    </button>
                  )}
                </div>
              </div>
            ),
          )}
        </div>
      )}
    </section>
  );
}
