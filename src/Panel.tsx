import { useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { Project, Prompt, RenderCtx } from "./types";
import { extractInputs, fetchCtx, renderTemplate, type RenderResult } from "./render";

const ALL = "全部";

function scorePrompt(p: Prompt, q: string): number {
  const terms = q.toLowerCase().split(/\s+/).filter(Boolean);
  if (!terms.length) return 0;
  const title = p.title.toLowerCase();
  const tags = p.tags.join(" ").toLowerCase();
  const cat = p.category.toLowerCase();
  const body = p.body.toLowerCase();
  let total = 0;
  for (const t of terms) {
    let s = 0;
    if (title === t) s = 100;
    else if (title.startsWith(t)) s = 80;
    else if (title.includes(t)) s = 60;
    else if (tags.includes(t)) s = 40;
    else if (cat.includes(t)) s = 30;
    else if (body.includes(t)) s = 10;
    if (s === 0) return 0;
    total += s;
  }
  return total;
}

type Overlay = {
  prompt: Prompt;
  labels: string[];
  values: Record<string, string>;
  edited: string | null;
};

export default function Panel() {
  const [prompts, setPrompts] = useState<Prompt[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [showContext, setShowContext] = useState<RenderCtx | null>(null);
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState(ALL);
  const [selected, setSelected] = useState(0);
  const [overlay, setOverlay] = useState<Overlay | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const itemRefs = useRef<(HTMLDivElement | null)[]>([]);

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
    } catch (e) {
      console.error("refresh failed", e);
    }
  };

  useEffect(() => {
    invoke("js_log", { msg: "frontend mounted" });
    refresh();
    const un1 = listen("prompts-changed", () => refresh());
    const un2 = listen("panel-shown", () => {
      setOverlay(null);
      setQuery("");
      setCategory(ALL);
      setSelected(0);
      refresh();
      setTimeout(() => inputRef.current?.focus(), 30);
    });
    return () => {
      un1.then((f) => f());
      un2.then((f) => f());
    };
  }, []);

  const categories = useMemo(() => {
    const set = new Set<string>();
    prompts.forEach((p) => set.add(p.category));
    return [ALL, ...Array.from(set).sort((a, b) => a.localeCompare(b, "zh"))];
  }, [prompts]);

  const filtered = useMemo(() => {
    const q = query.trim();
    const list = prompts.filter((p) => category === ALL || p.category === category);
    if (q) {
      return list
        .map((p) => ({ p, s: scorePrompt(p, q) }))
        .filter((x) => x.s > 0)
        .sort(
          (a, b) =>
            b.s - a.s ||
            Number(b.p.pinned) - Number(a.p.pinned) ||
            b.p.lastUsedAt - a.p.lastUsedAt ||
            a.p.order - b.p.order ||
            a.p.title.localeCompare(b.p.title, "zh"),
        )
        .map((x) => x.p);
    }
    return [...list].sort((a, b) => {
      if (a.pinned !== b.pinned) return Number(b.pinned) - Number(a.pinned);
      if (a.pinned && b.pinned) return a.order - b.order;
      const au = a.lastUsedAt > 0 ? 1 : 0;
      const bu = b.lastUsedAt > 0 ? 1 : 0;
      if (au !== bu) return bu - au;
      if (au && bu && a.lastUsedAt !== b.lastUsedAt) return b.lastUsedAt - a.lastUsedAt;
      return a.order - b.order || a.title.localeCompare(b.title, "zh");
    });
  }, [prompts, query, category]);

  useEffect(() => {
    setSelected(0);
  }, [query, category]);

  useEffect(() => {
    itemRefs.current[selected]?.scrollIntoView({ block: "nearest" });
  }, [selected]);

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

  const cycleProject = async () => {
    if (!projects.length) return;
    const idx = projects.findIndex((p) => p.id === showContext?.project?.id);
    const next = projects[(idx + 1) % projects.length];
    await invoke("set_active_project", { id: next.id });
    refresh();
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing) return;
      if (overlay) {
        if (e.key === "Escape") {
          e.preventDefault();
          setOverlay(null);
          return;
        }
        if (e.key === "Enter" && (e.ctrlKey || !(e.target instanceof HTMLTextAreaElement))) {
          e.preventDefault();
          confirmOverlay(e.ctrlKey ? "copy" : "paste");
        }
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        invoke("hide_panel_cmd");
        return;
      }
      if (e.key === "Tab") {
        e.preventDefault();
        cycleProject();
        return;
      }
      if (e.ctrlKey && e.key.toLowerCase() === "m") {
        e.preventDefault();
        invoke("open_manager");
        return;
      }
      const list = filtered;
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setSelected((s) => Math.min(s + 1, Math.max(list.length - 1, 0)));
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        setSelected((s) => Math.max(s - 1, 0));
        return;
      }
      if (e.key === "Enter") {
        e.preventDefault();
        const p = list[selected];
        if (p) startExecute(p, e.ctrlKey ? "copy" : "paste");
        return;
      }
      if (query.trim() === "" && /^[1-9]$/.test(e.key) && !e.ctrlKey && !e.altKey && !e.metaKey) {
        const p = list[Number(e.key) - 1];
        if (p) {
          e.preventDefault();
          startExecute(p, "paste");
        }
        return;
      }
      if (/^F([1-9]|1[0-2])$/.test(e.key)) {
        const p = prompts.find((x) => x.shortcut.toUpperCase() === e.key.toUpperCase());
        if (p) {
          e.preventDefault();
          startExecute(p, e.ctrlKey ? "copy" : "paste");
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [filtered, selected, query, prompts, overlay, showContext, projects]);

  const overlayRender: RenderResult | null =
    overlay && showContext
      ? renderTemplate(overlay.prompt.body, showContext, overlay.values)
      : null;

  return (
    <div className="panel">
      <div className="search-row">
        <input
          ref={inputRef}
          className="search"
          autoFocus
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="搜索快捷指令、标签、正文…"
          spellCheck={false}
        />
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
            onClick={() => startExecute(p, "paste")}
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
            <button className="primary" onClick={() => confirmOverlay("paste")}>
              粘贴 (Enter)
            </button>
            <button onClick={() => confirmOverlay("copy")}>只复制 (Ctrl+Enter)</button>
            <button className="ghost" onClick={() => setOverlay(null)}>
              返回 (Esc)
            </button>
          </div>
        </div>
      )}

      <div className="footer">
        <span>↑↓ 选择 · Enter 粘贴 · Ctrl+Enter 只复制 · 1~9 直选 · Esc / 点外部 关闭</span>
        <span className="footer-right">
          <span title="Tab 切换当前项目">
            项目：{showContext?.project?.name ?? "未选择"}（Tab 切）
          </span>
          <button className="link-btn" title="打开管理中心 (Ctrl+M)" onClick={() => invoke("open_manager")}>
            管理 ⚙
          </button>
          <span>{filtered.length} 条</span>
        </span>
      </div>
    </div>
  );
}
