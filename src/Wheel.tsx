import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { invoke } from "@tauri-apps/api/core";
import type { Project, Prefs, WheelFunction } from "./types";
import { WHEEL_HOTKEY_LABEL } from "./hotkey";
import { projectTree } from "./projectTree";
import {
  directionsOf,
  pinnedProjectsOf,
  recentProjectsOf,
  functionLabel,
} from "./prefsModel";
import {
  DIAL,
  INNER_RADIUS,
  OUTER_RADIUS,
  PROJECT_SLOTS,
  ALL_SLOT_ANGLE,
  LONG_PRESS_MS,
  dialCoords,
  hitTest,
  pointOn,
  pickOuterProjects,
  startGesture,
  armGesture,
  moveGesture,
  shouldExecute,
  endGesture,
  dragReady,
  IDLE,
  type Gesture,
  type Pointer,
  type WheelHit,
} from "./wheelModel";
import "./wheel.css";

export type WheelHandler = (fn: WheelFunction) => void | string | Promise<void | string>;
export type WheelProjectHandler = (p: Project) => void | string | Promise<void | string>;

type Props = {
  mode: "orbit" | "embedded";
  /** 热键会话编号：旧会话的延迟回调要忽略 */
  session?: number;
  layout?: "full" | "docked";
  projects: Project[];
  active?: string;
  prefs?: Prefs;
  onFunction: WheelHandler;
  onProject: WheelProjectHandler;
  onClose?: () => void;
};

import {OrbitIcon} from "./OrbitIcon";

type Phase = "idle" | "pressing" | "armed";

export default function Wheel({
  mode,
  session,
  layout = "full",
  projects,
  active,
  prefs,
  onFunction,
  onProject,
  onClose,
}: Props) {
  const dirs = useMemo(() => directionsOf(prefs), [prefs]);
  const tree = useMemo(() => projectTree(projects), [projects]);
  const paths = useMemo(() => new Map(tree.map((r) => [r.project.id, r.path])), [tree]);
  const ordered = useMemo(() => tree.map((r) => r.project), [tree]);
  const outer = useMemo(
    () => pickOuterProjects(ordered, pinnedProjectsOf(prefs), recentProjectsOf(prefs)),
    [ordered, prefs],
  );
  const activeProject = projects.find((p) => p.id === active);

  const dialRef = useRef<HTMLDivElement>(null);
  const timerRef = useRef<number>(0);
  const gestureRef = useRef<Gesture>(IDLE);
  const pointerRef = useRef<Pointer | null>(null);
  const phaseRef = useRef<Phase>("idle");
  const secondRef = useRef(false);
  const pickerRef = useRef(false);
  const dragTargetRef = useRef<WheelHit | null>(null);

  const [phase, setPhaseState] = useState<Phase>("idle");
  const [second, setSecondState] = useState(false);
  const [hot, setHot] = useState<WheelHit | null>(null);
  const [dragTarget, setDragTargetState] = useState<WheelHit | null>(null);
  const [notice, setNotice] = useState("");
  const [picker, setPickerState] = useState(false);
  const [pickerQuery, setPickerQuery] = useState("");
  const [pickerCat, setPickerCat] = useState("*");
  const [scale, setScale] = useState(1);

  const latest = useRef({ dirs, outer, active, mode, session, onFunction, onProject, onClose, projects, tree });
  latest.current = { dirs, outer, active, mode, session, onFunction, onProject, onClose, projects, tree };

  function setPhase(p: Phase) {
    phaseRef.current = p;
    setPhaseState(p);
  }
  function openSecond() {
    if (secondRef.current) return;
    secondRef.current = true;
    setSecondState(true);
    setNotice("");
  }
  function closeSecond() {
    secondRef.current = false;
    setSecondState(false);
  }
  function setPicker(open: boolean) {
    pickerRef.current = open;
    setPickerState(open);
    if (open) {
      setPickerQuery("");
      setPickerCat("*");
    }
  }
  function setDragTarget(t: WheelHit | null) {
    dragTargetRef.current = t;
    setDragTargetState(t);
  }
  function stopTimer() {
    if (timerRef.current) {
      window.clearTimeout(timerRef.current);
      timerRef.current = 0;
    }
  }

  // ---------- 表盘自适应缩放（窗口大小 / 停靠缩小 / DPI 变化） ----------
  useLayoutEffect(() => {
    function fit() {
      const w = window.innerWidth;
      const h = window.innerHeight;
      const s = Math.min(1, (w - 12) / 560, (h - 104) / 540);
      setScale(Math.max(0.3, Number(s.toFixed(3))));
    }
    fit();
    window.addEventListener("resize", fit);
    return () => window.removeEventListener("resize", fit);
  }, []);

  // ---------- 命中判定 ----------
  function currentHit(pointer: Pointer | null): WheelHit | null {
    if (!pointer) return null;
    return hitTest(pointer.x, pointer.y, {
      secondOpen: secondRef.current,
      outerCount: latest.current.outer.length,
    });
  }

  function hitName(hit: WheelHit | null): string {
    if (!hit) return "";
    if (hit.ring === "inner") return functionLabel(latest.current.dirs[hit.index]);
    if (hit.slot === "all") return "全部项目";
    return latest.current.outer[hit.slot]?.name ?? "项目";
  }

  async function activateHit(hit: WheelHit) {
    if (hit.ring === "inner") {
      const fn = latest.current.dirs[hit.index];
      if (fn === "switch-project" && latest.current.mode !== "orbit") {
        if (secondRef.current) {
          setNotice("选择外圈项目 · 全部项目可搜索");
        } else {
          openSecond();
          setNotice("选择外圈项目 · 全部项目可搜索");
        }
        return;
      }
      setNotice("");
      try {
        const msg = await latest.current.onFunction(fn);
        if (typeof msg === "string" && msg) setNotice(msg);
      } catch (e) {
        setNotice("操作失败：" + String(e));
      }
      return;
    }
    if (hit.slot === "all") {
      setPicker(true);
      return;
    }
    const target = latest.current.outer[hit.slot];
    if (target) await selectProject(target);
  }

  async function selectProject(p: Project) {
    closeSecond();
    setHot(null);
    setDragTarget(null);
    try {
      const msg = await latest.current.onProject(p);
      setNotice(typeof msg === "string" ? msg : "已切换 · " + p.name);
    } catch (e) {
      setNotice("切换失败：" + String(e));
    }
  }

  // ---------- 手势：短按停留、长按满阈值才能划选 ----------
  function beginGesture() {
    stopTimer();
    gestureRef.current = startGesture();
    setDragTarget(null);
    setPhase("pressing");
    setNotice("");
    timerRef.current = window.setTimeout(() => {
      timerRef.current = 0;
      if (gestureRef.current.phase !== "pressing") return;
      gestureRef.current = armGesture(gestureRef.current, pointerRef.current);
      setPhase("armed");
    }, LONG_PRESS_MS);
  }

  function cancelGesture() {
    stopTimer();
    gestureRef.current = endGesture();
    setDragTarget(null);
    setHot(null);
    setPhase("idle");
  }

  function finishGesture() {
    stopTimer();
    const g = gestureRef.current;
    const p = pointerRef.current;
    let exec: WheelHit | null = null;
    if (g.phase === "armed") {
      const hit = currentHit(p);
      if (shouldExecute(g, p, hit)) exec = hit;
    }
    gestureRef.current = endGesture();
    setDragTarget(null);
    setHot(null);
    setPhase("idle");
    // 短按、抖动、回中心、移出后松开：不执行也不关闭
    if (exec) void activateHit(exec);
  }

  // 指针移动：换算成表盘坐标；划选时判定目标，空闲时做悬停高亮
  function onPointerMove(e: React.PointerEvent) {
    const dial = dialRef.current;
    if (!dial) return;
    const rect = dial.getBoundingClientRect();
    const p = dialCoords(e.clientX, e.clientY, rect);
    pointerRef.current = p;
    const phaseNow = phaseRef.current;
    if (phaseNow === "armed") {
      gestureRef.current = moveGesture(gestureRef.current, p);
      if (!dragReady(gestureRef.current, p)) {
        // 阈值重新取了基准，位移还不够：不高亮任何目标
        if (dragTargetRef.current) setDragTarget(null);
        return;
      }
      let hit = currentHit(p);
      if (hit && hit.ring === "inner" && hit.index === 0 && !secondRef.current) {
        // 划到内圈「切换项目」时顺手展开外圈，继续往外拖就能选项目
        openSecond();
        hit = currentHit(p);
      }
      const prev = dragTargetRef.current;
      if (JSON.stringify(prev) !== JSON.stringify(hit)) setDragTarget(hit);
      return;
    }
    if (phaseNow === "idle") {
      const hit = currentHit(p);
      setHot(hit);
      if (hit && hit.ring === "inner" && hit.index === 0 && !secondRef.current) openSecond();
    }
  }

  // ---------- 热键会话事件（仅独立轮盘窗口） ----------
  useEffect(() => {
    if (mode !== "orbit") return;
    let disposed = false;
    let off: (() => void) | undefined;
    listen<{ state?: string; session?: number }>("orbit-key", ({ payload }) => {
      if (!payload) return;
      if (session !== undefined && payload.session !== undefined && payload.session !== session) {
        return; // 旧会话的延迟回调
      }
      if (payload.state === "down") beginGesture();
      else if (payload.state === "up") finishGesture();
    }).then((f) => {
      if (disposed) f();
      else off = f;
    });
    const onBlur = () => cancelGesture();
    window.addEventListener("blur", onBlur);
    return () => {
      disposed = true;
      off?.();
      stopTimer();
      window.removeEventListener("blur", onBlur);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, session]);

  // 指针事件挂在外层：外圈按钮之间的空隙、圆盘外的空白也要能跟踪，避免跨圈时丢目标

  // ---------- 键盘（Esc / 数字键直选） ----------
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.isComposing || e.keyCode === 229) return;
      const el = e.target as HTMLElement | null;
      const typing =
        !!el &&
        (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable);
      if (e.key === "Escape") {
        e.preventDefault();
        if (pickerRef.current) {
          setPicker(false);
          return;
        }
        if (secondRef.current) {
          closeSecond();
          setNotice("");
          return;
        }
        cancelGesture();
        latest.current.onClose?.();
        return;
      }
      if (typing) return;
      if (/^[1-8]$/.test(e.key) && !e.ctrlKey && !e.altKey && !e.metaKey && !pickerRef.current) {
        e.preventDefault();
        void activateHit({ ring: "inner", index: Number(e.key) - 1 });
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 操作结果提示自动消失，避免一直占着提示条
  useEffect(() => {
    if (!notice) return;
    const t = window.setTimeout(() => {
      if (!secondRef.current && phaseRef.current === "idle") {
        setNotice((cur) => (cur === notice ? "" : cur));
      }
    }, 2600);
    return () => window.clearTimeout(t);
  }, [notice]);

  // 点击空白（不是按钮、输入框、提示条、项目选择浮层）才收起
  function onRootClick(e: React.MouseEvent) {
    const el = e.target as HTMLElement | null;
    if (el?.closest("button, input, select, textarea, .wheel-hint, .wheel-picker, .hub, .dial")) return;
    if (pickerRef.current) {
      setPicker(false);
      return;
    }
    cancelGesture();
    latest.current.onClose?.();
  }

  // 外圈展开时，划选中的内圈目标如果被外圈遮挡，则以实际命中为准
  const effectiveHot = phase === "armed" ? dragTarget : hot;

  function isLit(hit: WheelHit): boolean {
    if (!effectiveHot) return false;
    if (effectiveHot.ring !== hit.ring) return false;
    if (hit.ring === "inner" && effectiveHot.ring === "inner") return hit.index === effectiveHot.index;
    if (hit.ring === "outer" && effectiveHot.ring === "outer") return hit.slot === effectiveHot.slot;
    return false;
  }

  const hint = (() => {
    if (picker) return "全部项目 · 点击切换当前项目，Esc 返回";
    if (notice) return notice;
    if (phase === "armed") {
      if (dragTarget) return "松开选择 · " + hitName(dragTarget);
      if (pointerRef.current && dragReady(gestureRef.current, pointerRef.current)) {
        return "这里没有可选项 · 松开保持展开";
      }
      return "划选已开启 · 移向目标再松开";
    }
    if (phase === "pressing") return secondRef.current ? "选择外圈项目 · 全部项目可搜索" : "可继续选择";
    if (second) return "选择外圈项目 · 全部项目可搜索";
    return mode === "orbit" ? `${WHEEL_HOTKEY_LABEL} 或点空白收起 · 点击选择 · 长按可拖选` : "点击选择 · Esc 关闭";
  })();

  // ---------- 项目选择浮层（全部项目 + 分类搜索） ----------
  const roots = tree.filter((r) => r.ancestors.length === 0);
  const pickerMembers = (() => {
    let rows = tree;
    if (pickerCat !== "*") {
      rows = rows.filter(
        (r) => r.project.id === pickerCat || r.ancestors.includes(pickerCat),
      );
    }
    const q = pickerQuery.trim().toLowerCase();
    if (q) rows = rows.filter((r) => (r.path + " " + r.project.name).toLowerCase().includes(q));
    return rows;
  })();

  const outerCount = outer.length;
  const center = DIAL / 2;

  return (
    <div
      className={
        "orbit" +
        (layout === "docked" ? " is-docked" : "") +
        (mode === "embedded" ? " is-embedded" : "")
      }
      onClick={onRootClick}
      onPointerDownCapture={(e) => {
        const el = e.target as HTMLElement | null;
        void invoke("js_log", {
          msg: `wheel pointerdown trusted=${e.isTrusted} btn=${e.button} x=${Math.round(e.clientX)} y=${Math.round(e.clientY)} target=${el?.tagName}.${String(el?.className ?? "").slice(0, 24)}`,
        });
      }}
      onPointerMove={onPointerMove}
    >
      <div className="orbit-stage">
        <div
          className="dial"
          ref={dialRef}
          style={{ ["--wheel-scale" as string]: String(scale) }}
          onPointerLeave={() => {
            if (phaseRef.current === "idle") setHot(null);
          }}
        >
          {second && (
            <div className="outer-halo" aria-hidden="true" />
          )}
          {mode === "orbit" && <svg className="slices" viewBox="-220 -220 440 440">
            {dirs.map((_,i)=><path key={i} transform={"rotate("+i*45+")"} d="M-83.8 -202.3 A219 219 0 0 1 83.8 -202.3 L34.4 -83.1 A90 90 0 0 0 -34.4 -83.1Z"
              className={isLit({ring:"inner",index:i})?"on":""}
              onClick={()=>void activateHit({ring:"inner",index:i})}/>)}
          </svg>}
          {dirs.map((fn, i) => {
            const pt = pointOn(INNER_RADIUS, (i * Math.PI) / 4);
            const lit = isLit({ ring: "inner", index: i });
            return (
              <button
                key={i}
                type="button"
                tabIndex={-1}
                title={functionLabel(fn)}
                aria-label={functionLabel(fn)}
                className={"fn" + (lit ? " lit" : "") + (fn === "switch-project" ? " top" : "")}
                style={{ left: center + pt.x, top: center + pt.y }}
                onClick={() => void activateHit({ ring: "inner", index: i })}
              >
                <i aria-hidden="true"><OrbitIcon name={fn}/></i>
                <span>{functionLabel(fn)}</span>
              </button>
            );
          })}

          {second && (
            <>
              <button
                type="button"
                tabIndex={-1}
                className={"outer all" + (isLit({ ring: "outer", slot: "all" }) ? " lit" : "")}
                style={{
                  left: center + pointOn(OUTER_RADIUS, ALL_SLOT_ANGLE).x,
                  top: center + pointOn(OUTER_RADIUS, ALL_SLOT_ANGLE).y,
                }}
                title={"全部项目" + (projects.length > outerCount ? `（还有 ${projects.length - outerCount} 个）` : "")}
                onClick={() => setPicker(true)}
              >
                <span>全部项目</span>
                <small>{projects.length} 个</small>
              </button>
              {outer.map((p, i) => {
                const angle = PROJECT_SLOTS[i];
                const pt = pointOn(OUTER_RADIUS, angle);
                const lit = isLit({ ring: "outer", slot: i });
                return (
                  <button
                    key={p.id}
                    type="button"
                    tabIndex={-1}
                    title={paths.get(p.id) ?? p.name}
                    className={"outer proj" + (lit ? " lit" : "") + (p.id === active ? " current" : "")}
                    style={{ left: center + pt.x, top: center + pt.y }}
                    onClick={() => void selectProject(p)}
                  >
                    <span>
                      {p.id === active ? "● " : ""}
                      {p.name}
                    </span>
                  </button>
                );
              })}
            </>
          )}

          <div className="hub" title="收起轮盘" onClick={onClose} aria-label="当前项目">
            <small>当前项目</small>
            <strong title={activeProject ? paths.get(activeProject.id) : undefined}>
              {activeProject?.name ?? "未选择"}
            </strong>
            <small>{second ? "外圈 · 选择项目" : phase === "armed" ? "松开保持展开" : "◈"}</small>
          </div>
        </div>

        {picker && (
          <div className="wheel-picker" onClick={(e) => e.stopPropagation()}>
            <div className="picker-head">
              <strong>全部项目</strong>
              <span>{activeProject ? "当前 · " + activeProject.name : "尚未选择当前项目"}</span>
              <button type="button" className="picker-close" onClick={() => setPicker(false)}>
                返回 Esc
              </button>
            </div>
            <input
              className="picker-search"
              autoFocus
              value={pickerQuery}
              placeholder="搜索项目名称或路径…"
              onChange={(e) => setPickerQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  e.preventDefault();
                  e.stopPropagation();
                  setPicker(false);
                }
              }}
            />
            <div className="picker-cats">
              <button
                type="button"
                className={pickerCat === "*" ? "on" : ""}
                onClick={() => setPickerCat("*")}
              >
                全部
              </button>
              {roots.map((r) => (
                <button
                  key={r.project.id}
                  type="button"
                  className={pickerCat === r.project.id ? "on" : ""}
                  onClick={() => setPickerCat(r.project.id)}
                >
                  {r.project.name}
                </button>
              ))}
            </div>
            <div className="picker-list ui-scroll">
              {pickerMembers.length === 0 && (
                <div className="picker-empty">
                  {projects.length === 0
                    ? "还没有项目档案 · 到管理中心的项目设置里添加"
                    : "没有匹配的项目"}
                </div>
              )}
              {pickerMembers.map((r) => (
                <button
                  key={r.project.id}
                  type="button"
                  className={"picker-item" + (r.project.id === active ? " current" : "")}
                  title={r.path}
                  onClick={() => {
                    setPicker(false);
                    void selectProject(r.project);
                  }}
                >
                  <span>
                    {r.project.id === active ? "● " : ""}
                    {r.project.name}
                  </span>
                  <small>{r.path}</small>
                </button>
              ))}
            </div>
          </div>
        )}
      </div>

      <div className={"wheel-hint" + (phase === "armed" ? " armed" : "")}>
        <div className="hint-line">{hint}</div>
        {!picker && (
          <small>
            {mode === "orbit"
              ? `再次按 ${WHEEL_HOTKEY_LABEL} 收起 · 输入时用 ${WHEEL_HOTKEY_LABEL}`
              : "点空白或 Esc 关闭"}
          </small>
        )}
      </div>
    </div>
  );
}
