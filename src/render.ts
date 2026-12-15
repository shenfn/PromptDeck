import { invoke } from "@tauri-apps/api/core";
import type { RenderCtx, RenderCtxRaw } from "./types";

export type RenderResult = {
  text: string;
  missing: string[];
  pending: string[];
};

const TOKEN = /\{\{\s*(input:[^}]+|[a-zA-Z_][a-zA-Z0-9_]*)\s*\}\}/g;

export function extractInputs(tpl: string): string[] {
  const set = new Set<string>();
  for (const m of tpl.matchAll(TOKEN)) {
    const key = m[1].trim();
    if (key.toLowerCase().startsWith("input:")) {
      set.add(key.slice(6).trim());
    }
  }
  return Array.from(set);
}

export function renderTemplate(
  tpl: string,
  ctx: RenderCtx,
  values: Record<string, string>,
): RenderResult {
  const missing: string[] = [];
  const pending: string[] = [];
  const text = tpl.replace(TOKEN, (whole, raw: string) => {
    const key = raw.trim();
    const lower = key.toLowerCase();
    if (lower.startsWith("input:")) {
      const label = key.slice(6).trim();
      const v = values[label];
      if (v !== undefined) return v;
      pending.push(label);
      return whole;
    }
    switch (lower) {
      case "workspace":
        if (ctx.workspace) return ctx.workspace;
        missing.push("workspace");
        return whole;
      case "project":
        if (ctx.project?.name) return ctx.project.name;
        missing.push("project");
        return whole;
      case "context":
        return ctx.context || "";
      case "clipboard":
        return ctx.clipboard || "";
      case "date":
        return ctx.date;
      default:
        return whole;
    }
  });
  return {
    text,
    missing: Array.from(new Set(missing)),
    pending: Array.from(new Set(pending)),
  };
}

export function todayStr(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export async function fetchCtx(): Promise<RenderCtx> {
  const raw = await invoke<RenderCtxRaw>("render_context");
  return { ...raw, date: todayStr() };
}
