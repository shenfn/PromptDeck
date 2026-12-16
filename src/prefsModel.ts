import type { Prefs, WheelFunction } from "./types";

/** 默认八向：上切项目、右上资料、右随手记、右下待办、下工作台、左下中转站、左快捷指令、左上交接 */
export const DEFAULT_DIRECTIONS: WheelFunction[] = [
  "switch-project",
  "project-docs",
  "note",
  "todo",
  "workbench",
  "tray",
  "prompts",
  "handoff",
];

export const WHEEL_FUNCTIONS: { id: WheelFunction; label: string; hint: string }[] = [
  { id: "switch-project", label: "切换项目", hint: "展开外圈项目，只在选中后切换当前项目" },
  { id: "project-docs", label: "项目资料", hint: "打开当前项目的资料与交接浮窗" },
  { id: "note", label: "随手记", hint: "打开浮动随手记，继续上次草稿" },
  { id: "todo", label: "待办", hint: "在工作台快速查看和新增待办" },
  { id: "workbench", label: "工作台", hint: "打开工作台首页，继续写与最近内容" },
  { id: "tray", label: "中转站", hint: "打开随手记并展开中转站侧栏" },
  { id: "prompts", label: "快捷指令", hint: "打开指令搜索面板" },
  { id: "handoff", label: "交接", hint: "打开交接浮窗，阅读或保存交接" },
  { id: "composer", label: "接手项目", hint: "为当前项目生成接手 Prompt" },
  { id: "search", label: "搜索", hint: "打开全局搜索面板" },
  { id: "manager", label: "管理中心", hint: "打开管理中心" },
];

const FUNCTION_IDS = new Set<string>(WHEEL_FUNCTIONS.map((f) => f.id));

export function functionLabel(id: WheelFunction): string {
  return WHEEL_FUNCTIONS.find((f) => f.id === id)?.label ?? id;
}

/** 读取八个方向的功能配置；缺失或非法位置回退到默认值 */
export function directionsOf(prefs: Prefs | undefined): WheelFunction[] {
  const list = prefs?.wheel?.directions;
  if (!Array.isArray(list)) return [...DEFAULT_DIRECTIONS];
  return DEFAULT_DIRECTIONS.map((fallback, i) => {
    const v = list[i];
    return typeof v === "string" && FUNCTION_IDS.has(v) ? (v as WheelFunction) : fallback;
  });
}

export function pinnedProjectsOf(prefs: Prefs | undefined): string[] {
  const list = prefs?.wheel?.pinnedProjects;
  return Array.isArray(list) ? list.filter((x): x is string => typeof x === "string") : [];
}

export function recentProjectsOf(prefs: Prefs | undefined): string[] {
  const list = prefs?.recentProjects;
  return Array.isArray(list) ? list.filter((x): x is string => typeof x === "string") : [];
}

/** 切换固定状态：固定时放到最前，取消时移除 */
export function togglePinned(list: string[], id: string): string[] {
  return list.includes(id) ? list.filter((x) => x !== id) : [id, ...list];
}
