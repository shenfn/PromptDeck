import { useEffect, useMemo, useRef, useState } from "react";
import type { DragEvent, KeyboardEvent } from "react";
import { changed, entries, picture, prefs, update, type Clip } from "./inboxStore";
import { projectTree } from "./projectTree";
import {
  TRAY_KINDS,
  TRAY_PERIODS,
  countByKind,
  filterClips,
  isFiltered,
  type TrayClipLike,
  type TrayFilter,
} from "./trayModel";
import { sendInsert, sendNoteCommand, setDraggedClip } from "./noteBus";
import Inbox from "./Inbox";
import type { Project } from "./types";
import "./tray.css";

/** 已读过的截图 base64 缓存：重开侧栏、来回切换预览时不用反复读 IndexedDB */
const pictureCache = new Map<string, string>();
const PAGE = 40;

const EMPTY_FILTER: TrayFilter = { kind: "全部", project: "*", periodDays: 0, query: "" };

function timeText(t: number): string {
  const d = new Date(t);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function fullTime(t: number): string {
  return new Date(t).toLocaleString("zh-CN", { hour12: false });
}

function titleOf(c: Clip): string {
  if (c.kind === "截图") return "截图";
  const first = c.body.trim().split("\n")[0].replace(/^#+\s*/, "").slice(0, 60);
  return first || "未命名记录";
}

export default function Tray({ projects, onClose }: { projects: Project[]; onClose: () => void }) {
  const [items, setItems] = useState<Clip[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [filter, setFilter] = useState<TrayFilter>(EMPTY_FILTER);
  const [limit, setLimit] = useState(PAGE);
  const [selected, setSelected] = useState("");
  const [pics, setPics] = useState<Record<string, string>>({});
  const [picErr, setPicErr] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState(false);
  const [confirmId, setConfirmId] = useState("");
  const [status, setStatus] = useState("");
  const [statusBad, setStatusBad] = useState(false);
  const [full, setFull] = useState(false);

  const clickTimer = useRef<number | undefined>(undefined);
  const statusTimer = useRef<number | undefined>(undefined);
  const draggingId = useRef("");

  // ---------- 读取全量中转站数据 + 监听变化 ----------
  useEffect(() => {
    let alive = true;
    function load() {
      entries()
        .then((all) => {
          if (!alive) return;
          setItems(all);
          setLoadError("");
          setLoading(false);
        })
        .catch((e) => {
          if (!alive) return;
          setLoadError("读取中转站失败：" + String(e));
          setLoading(false);
        });
    }
    load();
    window.addEventListener(changed, load);
    return () => {
      alive = false;
      window.removeEventListener(changed, load);
    };
  }, []);

  useEffect(
    () => () => {
      if (clickTimer.current !== undefined) window.clearTimeout(clickTimer.current);
      if (statusTimer.current !== undefined) window.clearTimeout(statusTimer.current);
    },
    [],
  );

  // ---------- 项目路径 / 名称 ----------
  const rows = useMemo(() => projectTree(projects), [projects]);
  const names = useMemo(() => {
    const map = new Map<string, string>();
    for (const r of rows) map.set(r.project.id, r.path);
    map.set("", "未归类");
    for (const c of items) if (!map.has(c.project)) map.set(c.project, "原项目已移除");
    return map;
  }, [rows, items]);

  const projectName = (id: string) => names.get(id) ?? "原项目已移除";

  // ---------- 搜索元数据（截图没有正文，靠类型 + 项目名 + 时间也能搜到） ----------
  const enriched = useMemo<TrayClipLike[]>(
    () =>
      items.map((c) => ({
        ...c,
        meta: `${c.kind} ${projectName(c.project)} ${timeText(c.time)} ${fullTime(c.time)}`,
      })),
    [items, names],
  );

  const filtered = useMemo(() => {
    const projectIds =
      filter.project === "*"
        ? undefined
        : [filter.project, ...rows.filter((r) => r.ancestors.includes(filter.project)).map((r) => r.project.id)];
    return filterClips(enriched, { ...filter, projectIds }, Date.now());
  }, [enriched, filter, rows]);

  const visible = filtered.slice(0, limit);

  // ---------- 展开截图时异步读图片 ----------
  const selectedClip = selected ? items.find((c) => c.id === selected) : undefined;
  useEffect(() => {
    if (!selectedClip || selectedClip.kind !== "截图") return;
    const cached = pictureCache.get(selectedClip.id);
    if (cached) {
      setPics((p) => (p[selectedClip.id] === cached ? p : { ...p, [selectedClip.id]: cached }));
      return;
    }
    let alive = true;
    setPicErr((p) => {
      if (!p[selectedClip.id]) return p;
      const next = { ...p };
      delete next[selectedClip.id];
      return next;
    });
    picture(selectedClip.id)
      .then((b64) => {
        if (typeof b64 === "string" && b64) {
          pictureCache.set(selectedClip.id, b64);
          if (alive) setPics((p) => ({ ...p, [selectedClip.id]: b64 }));
        } else if (alive) {
          setPicErr((p) => ({ ...p, [selectedClip.id]: true }));
        }
      })
      .catch(() => {
        if (alive) setPicErr((p) => ({ ...p, [selectedClip.id]: true }));
      });
    return () => {
      alive = false;
    };
  }, [selectedClip]);

  const imageOf = (id: string) => pics[id] ?? pictureCache.get(id) ?? "";

  // ---------- 小工具 ----------
  function tell(message: string, bad = false) {
    setStatus(message);
    setStatusBad(bad);
    if (statusTimer.current !== undefined) window.clearTimeout(statusTimer.current);
    statusTimer.current = window.setTimeout(() => setStatus(""), 3000);
  }

  function patch(next: Partial<TrayFilter>) {
    setFilter((f) => ({ ...f, ...next }));
    setLimit(PAGE);
    setConfirmId("");
    setSelected("");
    if (clickTimer.current !== undefined) {
      window.clearTimeout(clickTimer.current);
      clickTimer.current = undefined;
    }
  }

  function toggle(id: string) {
    setConfirmId("");
    setSelected((cur) => (cur === id ? "" : id));
  }

  function clearFilters() {
    patch({ kind: "全部", project: "*", periodDays: 0, query: "" });
  }

  // ---------- 操作 ----------
  function insert(c: Clip) {
    if (c.kind === "截图") {
      const b64 = imageOf(c.id);
      if (!b64) {
        tell("图片还没读取完成，请稍候", true);
        return;
      }
      sendInsert({ type: "image", mime: "image/png", base64: b64, alt: "截图" });
    } else {
      sendInsert({ type: "text", text: c.body });
    }
    tell("已插入 · Ctrl+Z 可撤销");
    if (window.innerWidth <= 760) onClose();
  }

  async function toggleStar(c: Clip) {
    if (busy) return;
    setBusy(true);
    try {
      await update({ ...c, star: !c.star });
      tell(c.star ? "已取消收藏" : "已收藏");
    } catch (e) {
      tell("操作失败：" + String(e), true);
    } finally {
      setBusy(false);
    }
  }

  function saveAsNote(c: Clip) {
    if (c.kind === "截图") {
      const b64 = imageOf(c.id);
      if (!b64) {
        tell("图片还没读取完成，请稍候", true);
        return;
      }
      sendNoteCommand({
        type: "new-note",
        project: c.project || undefined,
        source: "tray",
        first: { type: "image", mime: "image/png", base64: b64, alt: "截图" },
      });
    } else {
      sendNoteCommand({
        type: "new-note",
        project: c.project || undefined,
        source: "tray",
        first: { type: "text", text: c.body },
      });
    }
    onClose();
  }

  async function removeClip(c: Clip) {
    if (busy) return;
    setBusy(true);
    try {
      await update(c, true);
      pictureCache.delete(c.id);
      setConfirmId("");
      setSelected((cur) => (cur === c.id ? "" : cur));
      tell("已删除");
    } catch (e) {
      tell("删除失败：" + String(e), true);
    } finally {
      setBusy(false);
    }
  }

  // ---------- 点击 / 双击（延迟 click，避免双击时先展开再插入） ----------
  function onRowClick(c: Clip) {
    if (clickTimer.current !== undefined) window.clearTimeout(clickTimer.current);
    clickTimer.current = window.setTimeout(() => {
      clickTimer.current = undefined;
      toggle(c.id);
    }, 220);
  }

  function onRowDoubleClick(c: Clip) {
    if (clickTimer.current !== undefined) {
      window.clearTimeout(clickTimer.current);
      clickTimer.current = undefined;
    }
    insert(c);
  }

  function onRowKey(e: KeyboardEvent<HTMLDivElement>, c: Clip) {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      toggle(c.id);
    }
  }

  // ---------- 拖到随手记 ----------
  function onDragStart(e: DragEvent<HTMLDivElement>, c: Clip) {
    draggingId.current = c.id;
    e.dataTransfer.effectAllowed = "copy";
    if (c.kind === "截图") {
      const cached = imageOf(c.id);
      setDraggedClip({ type: "image", mime: "image/png", base64: cached, alt: "截图" });
      e.dataTransfer.setData("text/plain", "截图");
      if (!cached) {
        picture(c.id)
          .then((b64) => {
            if (typeof b64 !== "string" || !b64) return;
            pictureCache.set(c.id, b64);
            if (draggingId.current === c.id) {
              setDraggedClip({ type: "image", mime: "image/png", base64: b64, alt: "截图" });
            }
          })
          .catch(() => {});
      }
    } else {
      setDraggedClip({ type: "text", text: c.body });
      e.dataTransfer.setData("text/plain", c.body);
    }
  }

  function onDragEnd() {
    draggingId.current = "";
    setDraggedClip(null);
  }

  // ---------- 界面状态 ----------
  const enabled = prefs().enabled;
  const stateError = localStorage.getItem("inbox-error");

  return (
    <div className="tray">
      <header className="tray-head">
        <div className="tray-title">
          <strong>中转站</strong>
          <span className="tray-total">{items.length} 条</span>
        </div>
        <div className="tray-head-actions">
          <button className="ui-btn sm" onClick={() => setFull(true)}>
            完整收件箱
          </button>
          <button className="ui-btn sm ghost" onClick={onClose}>
            收起 →
          </button>
        </div>
      </header>

      {stateError && <div className="tray-banner ui-notice error">{stateError}</div>}

      {!enabled && (
        <div className="tray-banner ui-notice tray-off">
          <span>自动记录未开启 · 仍可查看已保存内容</span>
          <button className="ui-btn sm" onClick={() => setFull(true)}>
            去开启
          </button>
        </div>
      )}

      <div className="tray-controls">
        <input
          className="ui-input tray-search"
          type="search"
          value={filter.query}
          placeholder="搜索全部留存内容（含旧收藏、截图项目名）"
          aria-label="搜索中转站"
          onChange={(e) => patch({ query: e.target.value })}
        />

        <div className="tray-kinds">
          {TRAY_KINDS.map((k) => (
            <button
              key={k}
              className="ui-chip"
              aria-pressed={filter.kind === k}
              onClick={() => patch({ kind: k })}
            >
              {k}
              <span className="tray-chip-count">{countByKind(items, k)}</span>
            </button>
          ))}
        </div>

        <div className="tray-filters">
          <select
            className="ui-select"
            aria-label="项目筛选"
            value={filter.project}
            onChange={(e) => patch({ project: e.target.value })}
          >
            <option value="*">所有项目</option>
            {rows.map((r) => (
              <option key={r.project.id} value={r.project.id}>
                {r.path}
              </option>
            ))}
          </select>
          <select
            className="ui-select"
            aria-label="时间筛选"
            value={filter.periodDays}
            onChange={(e) => patch({ periodDays: Number(e.target.value) })}
          >
            {TRAY_PERIODS.map((p) => (
              <option key={p.days} value={p.days}>
                {p.label}
              </option>
            ))}
          </select>
        </div>

        <div className="tray-summary">
          <span>
            {filtered.length} / {items.length} 条
          </span>
          {isFiltered(filter) && (
            <button className="ui-link" onClick={clearFilters}>
              清除筛选
            </button>
          )}
        </div>
      </div>

      <div className="tray-list ui-scroll">
        {loading && <p className="tray-empty">读取中转站…</p>}

        {!loading && loadError && <div className="ui-notice error">{loadError}</div>}

        {!loading && !loadError && !items.length && (
          <div className="ui-empty">
            复制文字、网址或截一张图后，记录会出现在这里。也可以先在随手记里直接写。
          </div>
        )}

        {!loading && !loadError && !!items.length && !filtered.length && (
          <div className="tray-nomatch">
            <p>没有匹配内容</p>
            <button className="ui-btn sm" onClick={clearFilters}>
              清除筛选
            </button>
          </div>
        )}

        {visible.map((c) => {
          const open = c.id === selected;
          const shot = c.kind === "截图";
          const image = shot ? imageOf(c.id) : "";
          const name = projectName(c.project);
          return (
            <article key={c.id} className={"tray-card" + (open ? " open" : "")}>
              <div
                className="tray-row"
                role="button"
                tabIndex={0}
                aria-expanded={open}
                draggable
                title={c.star ? "已收藏 · 双击插入光标处" : "双击插入光标处"}
                onClick={() => onRowClick(c)}
                onDoubleClick={() => onRowDoubleClick(c)}
                onKeyDown={(e) => onRowKey(e, c)}
                onDragStart={(e) => onDragStart(e, c)}
                onDragEnd={onDragEnd}
              >
                <div className="tray-row-title">
                  {c.star && <span className="tray-star">★</span>}
                  <span>{titleOf(c)}</span>
                </div>
                <div className="tray-row-meta">
                  <span>{name}</span>
                  <span>·</span>
                  <span>{timeText(c.time)}</span>
                  <span>·</span>
                  <span>{c.kind}</span>
                </div>
              </div>

              {open && (
                <div className="tray-detail">
                  {shot ? (
                    image ? (
                      <div className="tray-shot">
                        <img alt="截图预览" src={"data:image/png;base64," + image} />
                      </div>
                    ) : picErr[c.id] ? (
                      <p className="tray-detail-msg error">图片读取失败</p>
                    ) : (
                      <p className="tray-detail-msg">读取图片…</p>
                    )
                  ) : (
                    <pre className="tray-text ui-scroll">{c.body}</pre>
                  )}

                  <div className="tray-actions">
                    <button
                      className="ui-btn primary sm"
                      disabled={busy || (shot && !image)}
                      onClick={() => insert(c)}
                    >
                      插入光标处
                    </button>
                    <button className="ui-btn sm" disabled={busy} onClick={() => toggleStar(c)}>
                      {c.star ? "取消收藏" : "☆ 收藏"}
                    </button>
                    <button
                      className="ui-btn sm"
                      disabled={busy || (shot && !image)}
                      onClick={() => saveAsNote(c)}
                    >
                      存为新随手记
                    </button>
                    {confirmId === c.id ? (
                      <>
                        <span className="tray-confirm">删除这条记录？</span>
                        <button className="ui-btn sm" onClick={() => setConfirmId("")}>
                          取消
                        </button>
                        <button
                          className="ui-btn sm danger"
                          disabled={busy}
                          onClick={() => removeClip(c)}
                        >
                          确认删除
                        </button>
                      </>
                    ) : (
                      <button
                        className="ui-btn sm ghost danger"
                        disabled={busy}
                        onClick={() => setConfirmId(c.id)}
                      >
                        删除
                      </button>
                    )}
                  </div>
                </div>
              )}
            </article>
          );
        })}

        {filtered.length > limit && (
          <div className="tray-more">
            <button className="ui-btn sm" onClick={() => setLimit((n) => n + PAGE)}>
              加载更多（还剩 {filtered.length - limit} 条）
            </button>
          </div>
        )}
      </div>

      {status && <div className={"tray-status" + (statusBad ? " error" : "")}>{status}</div>}

      {full && <Inbox projects={projects} close={() => setFull(false)} />}
    </div>
  );
}
