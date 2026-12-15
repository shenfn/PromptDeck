import { useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open, save } from "@tauri-apps/plugin-dialog";
import { getCurrentWindow } from "@tauri-apps/api/window";
import type { Draft, Project, Prompt, RenderCtx } from "./types";
import { EMPTY_DRAFT, toDraft } from "./types";
import { fetchCtx, renderTemplate } from "./render";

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

type Page = "prompts" | "projects" | "io";

export default function Manager() {
  const [page, setPage] = useState<Page>("prompts");
  const [prompts, setPrompts] = useState<Prompt[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [ctx, setCtx] = useState<RenderCtx | null>(null);
  const [draft, setDraft] = useState<Draft>(EMPTY_DRAFT);
  const [isNew, setIsNew] = useState(true);
  const [filter, setFilter] = useState("");
  const [message, setMessage] = useState("");
  const [dirty, setDirty] = useState(false);

  const reload = async () => {
    const [pl, pr, c] = await Promise.all([
      invoke<Prompt[]>("list_prompts"),
      invoke<Project[]>("load_projects"),
      fetchCtx(),
    ]);
    setPrompts(pl);
    setProjects(pr);
    setCtx(c);
    return pl;
  };

  useEffect(() => {
    reload().then((list) => {
      if (list.length) {
        setDraft(toDraft(list[0]));
        setIsNew(false);
      }
    });
    const un = getCurrentWindow().onFocusChanged(({ payload }) => {
      if (payload) reload();
    });
    return () => {
      un.then((f) => f());
    };
  }, []);

  const categories = useMemo(
    () => Array.from(new Set(prompts.map((p) => p.category))).sort(),
    [prompts],
  );

  const filteredPrompts = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q) return prompts;
    return prompts.filter((p) =>
      (p.title + " " + p.tags.join(" ") + " " + p.category).toLowerCase().includes(q),
    );
  }, [prompts, filter]);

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

  const updProj = (i: number, fn: (p: Project) => Project) =>
    setProjects((ps) => ps.map((p, j) => (j === i ? fn(p) : p)));

  const addProject = () =>
    setProjects((ps) => [
      ...ps,
      {
        id: `p-${Date.now()}`,
        name: "新项目",
        paths: {
          windows: { workspace: "", contextPaths: [] },
          macos: { workspace: "", contextPaths: [] },
        },
      },
    ]);

  const removeProject = (i: number) => setProjects((ps) => ps.filter((_, j) => j !== i));

  const saveProjects = async () => {
    try {
      await invoke("save_projects", { projects });
      await reload();
      setMessage("项目档案已保存");
    } catch (e) {
      setMessage("保存失败：" + String(e));
    }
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

  return (
    <div className="mgr">
      <aside className="mgr-side">
        <div className="mgr-brand">PromptDeck 管理中心</div>
        <div className="mgr-tabs">
          <button
            className={page === "prompts" ? "tab active" : "tab"}
            onClick={() => setPage("prompts")}
          >
            指令
          </button>
          <button
            className={page === "projects" ? "tab active" : "tab"}
            onClick={() => setPage("projects")}
          >
            项目档案
          </button>
          <button className={page === "io" ? "tab active" : "tab"} onClick={() => setPage("io")}>
            导入导出
          </button>
        </div>

        {page === "prompts" && (
          <>
            <button className="primary mgr-new" onClick={newPrompt}>
              ＋ 新建指令
            </button>
            <input
              className="mgr-search"
              placeholder="筛选指令…"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
            />
            <div className="mgr-list">
              {filteredPrompts.map((p) => (
                <div
                  key={p.id}
                  className={"mgr-item" + (!isNew && draft.id === p.id ? " active" : "")}
                  onClick={() => selectPrompt(p)}
                >
                  <span className="mgr-item-title">{p.title}</span>
                  <span className="mgr-item-cat">{p.category}</span>
                </div>
              ))}
              {filteredPrompts.length === 0 && <div className="empty">没有指令</div>}
            </div>
          </>
        )}
        {page !== "prompts" && (
          <div className="mgr-side-note">
            {page === "projects"
              ? "每个项目可分别配置 Windows / macOS 的路径，变量渲染时按当前系统取对应平台。"
              : "导出用于备份/迁移；Markdown 目录可直接用编辑器或 AI 工具打开修改。"}
          </div>
        )}
      </aside>

      <main className="mgr-main">
        {page === "prompts" && (
          <div className="editor">
            <div className="editor-head">
              <span className="editor-title">{isNew ? "新建指令" : "编辑指令"}</span>
              <span className="spacer" />
              {message && <span className="msg">{message}</span>}
              {!isNew && (
                <button className="ghost danger" onClick={deletePrompt}>
                  删除
                </button>
              )}
              <button className="primary" disabled={!dirty && !isNew} onClick={savePrompt}>
                保存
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
                <div className="warn">
                  缺少变量：{preview.missing.map((m) => `{{${m}}}`).join(" ")}
                </div>
              )}
              {preview && preview.pending.length > 0 && (
                <div className="note">执行时会弹表单填写：{preview.pending.join("、")}</div>
              )}
              <pre className="preview-box">{preview?.text ?? ""}</pre>
            </div>
          </div>
        )}

        {page === "projects" && (
          <div className="editor">
            <div className="editor-head">
              <span className="editor-title">项目档案（projects.json）</span>
              <span className="spacer" />
              {message && <span className="msg">{message}</span>}
              <button onClick={addProject}>＋ 新建项目</button>
              <button className="primary" onClick={saveProjects}>
                保存项目档案
              </button>
            </div>
            <div className="proj-list">
              {projects.map((pr, i) => (
                <div className="proj-card" key={pr.id}>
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
                    {ctx?.activeProjectId === pr.id && <span className="badge">当前项目</span>}
                    <span className="spacer" />
                    <button className="ghost danger" onClick={() => removeProject(i)}>
                      删除
                    </button>
                  </div>
                  {(["windows", "macos"] as const).map((plat) => (
                    <div className="plat" key={plat}>
                      <div className="plat-name">{plat === "windows" ? "Windows" : "macOS"}</div>
                      <label className="fld">
                        <span>{"工作区路径（{{workspace}}）"}</span>
                        <input
                          value={pr.paths[plat].workspace}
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
                          rows={2}
                          value={pr.paths[plat].contextPaths.join("\n")}
                          onChange={(e) =>
                            updProj(i, (p) => ({
                              ...p,
                              paths: {
                                ...p.paths,
                                [plat]: {
                                  ...p.paths[plat],
                                  contextPaths: e.target.value
                                    .split(/\r?\n/)
                                    .map((s) => s.trim())
                                    .filter(Boolean),
                                },
                              },
                            }))
                          }
                          spellCheck={false}
                        />
                      </label>
                    </div>
                  ))}
                </div>
              ))}
              {projects.length === 0 && <div className="empty">还没有项目，点「新建项目」添加</div>}
            </div>
          </div>
        )}

        {page === "io" && (
          <div className="editor">
            <div className="editor-head">
              <span className="editor-title">导入导出</span>
            </div>
            {message && <div className="msg msg-block">{message}</div>}
            <div className="io-grid">
              <div className="io-card">
                <h3>JSON（完整备份）</h3>
                <p>包含全部指令与项目档案，适合备份 / 迁移。</p>
                <div className="io-btns">
                  <button className="primary" onClick={exportJson}>
                    导出 JSON…
                  </button>
                  <button onClick={importJson}>导入 JSON…</button>
                </div>
              </div>
              <div className="io-card">
                <h3>Markdown 目录（可编辑）</h3>
                <p>导出后是普通 .md 文件 + projects.json，可用 VS Code / Obsidian 直接改。</p>
                <div className="io-btns">
                  <button className="primary" onClick={exportMd}>
                    导出到目录…
                  </button>
                  <button onClick={importMd}>从目录导入…</button>
                </div>
              </div>
            </div>
            <div className="io-note">
              <div>数据目录（共享资产）：{ctx?.sharedDir}</div>
              <div>设备配置目录：%APPDATA%\PromptDeck\（settings.json / stats.json / app.log）</div>
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
