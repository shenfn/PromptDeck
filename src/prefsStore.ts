import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { Prefs } from "./types";

export {
  DEFAULT_DIRECTIONS,
  WHEEL_FUNCTIONS,
  directionsOf,
  functionLabel,
  pinnedProjectsOf,
  recentProjectsOf,
  togglePinned,
} from "./prefsModel";

export async function loadPrefs(): Promise<Prefs> {
  try {
    const v = await invoke<Prefs>("prefs_load");
    return v && typeof v === "object" ? v : {};
  } catch {
    return {};
  }
}

export async function savePrefs(patch: Prefs): Promise<Prefs> {
  return invoke<Prefs>("prefs_save", { value: patch });
}

/** 监听偏好变化（跨窗口），返回取消函数 */
export function onPrefsChanged(fn: (prefs: Prefs) => void): () => void {
  let disposed = false;
  let off: (() => void) | undefined;
  listen<Prefs>("prefs-changed", ({ payload }) => fn(payload)).then((f) => {
    if (disposed) f();
    else off = f;
  });
  return () => {
    disposed = true;
    off?.();
  };
}
