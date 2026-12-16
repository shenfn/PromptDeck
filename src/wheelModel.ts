/**
 * 轮盘的纯几何与手势判定（不碰 DOM，可在 Node 里单测）
 * 坐标系：以表盘中心为原点的 440×440 设计坐标，x 向右、y 向下，正上方角度为 0，顺时针为正
 */

export const DIAL = 440;
export const HUB_R = 84; // 中心圆（当前项目），不算任何目标
export const INNER_OUTER_R = 220; // 内圈命中外沿
export const OUTER_INNER_R = 221; // 外圈命中内沿，紧接着内圈，避免跨圈时掉进空隙
export const OUTER_R = 348; // 外圈命中外沿
export const INNER_RADIUS = 155; // 内圈按钮摆放半径
export const OUTER_RADIUS = 272; // 外圈按钮摆放半径
export const OUTER_SPREAD = 1.02; // 外圈可见角度范围（弧度，±）
export const OUTER_ANGLE_TOL = 0.17; // 外圈槽位命中角容差
export const PROJECT_SLOTS: readonly number[] = [-0.31, 0.31, -0.62, 0.62, -0.93, 0.93];
export const ALL_SLOT_ANGLE = 0;
export const OUTER_CAPACITY = PROJECT_SLOTS.length;
export const LONG_PRESS_MS = 300;
export const DRAG_MIN = 24;

export type WheelHit =
  | { ring: "inner"; index: number }
  | { ring: "outer"; slot: "all" }
  | { ring: "outer"; slot: number };

export type HitOptions = { secondOpen: boolean; outerCount: number };

/** 把屏幕坐标换算成表盘设计坐标（兼容 CSS 缩放与停靠缩小） */
export function dialCoords(
  clientX: number,
  clientY: number,
  rect: { left: number; top: number; width: number; height: number },
): { x: number; y: number } {
  const size = rect.width || DIAL;
  return {
    x: (clientX - rect.left) * (DIAL / size) - DIAL / 2,
    y: (clientY - rect.top) * (DIAL / size) - DIAL / 2,
  };
}

/** 命中判定：中心/盘外/空槽 → null；点击与划选共用同一套计算 */
export function hitTest(x: number, y: number, opts: HitOptions): WheelHit | null {
  if (x === 0 && y === 0) return null;
  const d = Math.hypot(x, y);
  if (d < HUB_R) return null;
  const a = Math.atan2(x, -y);
  if (d <= INNER_OUTER_R) {
    const index = (((Math.round((a * 4) / Math.PI) % 8) + 8) % 8) | 0;
    return { ring: "inner", index };
  }
  if (!opts.secondOpen) return null;
  if (d < OUTER_INNER_R || d > OUTER_R) return null;
  if (Math.abs(a) > OUTER_SPREAD + 0.001) return null;
  // 外圈：正中是「全部项目」，两侧是项目槽位（按距中心由近到远排列）
  let best: { slot: "all" | number; angle: number; diff: number } = {
    slot: "all",
    angle: ALL_SLOT_ANGLE,
    diff: Math.abs(a - ALL_SLOT_ANGLE),
  };
  PROJECT_SLOTS.forEach((angle, i) => {
    const diff = Math.abs(a - angle);
    if (diff < best.diff) best = { slot: i, angle, diff };
  });
  if (best.diff > OUTER_ANGLE_TOL) return null;
  if (best.slot === "all") return { ring: "outer", slot: "all" };
  return best.slot < opts.outerCount ? { ring: "outer", slot: best.slot } : null;
}

export function pointOn(radius: number, angle: number): { x: number; y: number } {
  return { x: radius * Math.sin(angle), y: -radius * Math.cos(angle) };
}

/** 外圈最多 6 个项目：固定常用优先，余位最近项目，再补其余（按项目树顺序） */
export function pickOuterProjects<T extends { id: string }>(
  ordered: T[],
  pinned: string[],
  recent: string[],
): T[] {
  const byId = new Map(ordered.map((p) => [p.id, p]));
  const out: T[] = [];
  const seen = new Set<string>();
  for (const id of [...pinned, ...recent]) {
    const p = byId.get(id);
    if (p && !seen.has(id) && out.length < OUTER_CAPACITY) {
      out.push(p);
      seen.add(id);
    }
  }
  for (const p of ordered) {
    if (out.length >= OUTER_CAPACITY) break;
    if (!seen.has(p.id)) {
      out.push(p);
      seen.add(p.id);
    }
  }
  return out;
}

// ============ 手势：短按不执行，长按够了才允许划选 ============

export type Pointer = { x: number; y: number };
export type GesturePhase = "idle" | "pressing" | "armed";
export type Gesture = { phase: GesturePhase; base: Pointer | null };

export const IDLE: Gesture = { phase: "idle", base: null };

/** 隐藏时第一次按下：立即开始新手势会话（忽略自动重复由上层处理） */
export function startGesture(): Gesture {
  return { phase: "pressing", base: null };
}

/** 到达长按阈值：重新取位移基准（用此刻指针位置） */
export function armGesture(g: Gesture, pointer: Pointer | null): Gesture {
  if (g.phase !== "pressing") return g;
  return { phase: "armed", base: pointer ? { ...pointer } : null };
}

/** 划选过程中指针移动：首次拿到位置时把基准补上，位移从 0 开始算 */
export function moveGesture(g: Gesture, pointer: Pointer): Gesture {
  if (g.phase !== "armed") return g;
  if (!g.base) return { phase: "armed", base: { ...pointer } };
  return g;
}

/** 位移是否已达到最小拖选距离 */
export function dragReady(g: Gesture, pointer: Pointer | null): boolean {
  if (g.phase !== "armed" || !g.base || !pointer) return false;
  return Math.hypot(pointer.x - g.base.x, pointer.y - g.base.y) >= DRAG_MIN;
}

/** 松开按键：只有长按已开启且位移够大才允许执行命中的目标（由上层传 target） */
export function shouldExecute(
  g: Gesture,
  pointer: Pointer | null,
  target: WheelHit | null,
): boolean {
  return g.phase === "armed" && dragReady(g, pointer) && target !== null;
}

/** 松开后一律回到点击模式，不关闭、不残留旧目标 */
export function endGesture(): Gesture {
  return IDLE;
}

/** 外圈展开时应高亮外圈槽位还是内圈：给提示文案用 */
export function hitLabel(hit: WheelHit | null): string {
  if (!hit) return "";
  if (hit.ring === "inner") return `功能 ${hit.index + 1}`;
  if (hit.slot === "all") return "全部项目";
  return `项目 ${hit.slot + 1}`;
}
