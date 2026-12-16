/**
 * 面板跨类型检索的纯函数（不依赖 Tauri / React，方便单测）
 * 指令按原有评分排序；项目资料 / 随手记 / 中转站 / 项目 分别匹配后拼成扁平结果列表
 */

import type { Doc } from "./Handoff.tsx";
import type { Clip } from "./inboxStore.ts";
import type { Note, Project, Prompt } from "./types.ts";
import { plainText, summaryOf } from "./noteText.ts";
import { projectTree } from "./projectTree.ts";

/** 每组（资料 / 随手记 / 中转站 / 项目）最多显示条数 */
export const PER_KIND_LIMIT = 8;

export type SearchResult =
  | { kind: "prompt"; key: string; prompt: Prompt }
  | { kind: "doc"; key: string; doc: Doc; projectName: string }
  | { kind: "note"; key: string; note: Note; title: string; projectName?: string }
  | { kind: "clip"; key: string; clip: Clip; projectName: string }
  | { kind: "project"; key: string; project: Project; path: string };

export type SearchSources = {
  query: string;
  /** 已经按分类 chip 筛过的指令（query 为空时也用它） */
  prompts: Prompt[];
  docs: Doc[];
  notes: Note[];
  clips: Clip[];
  projects: Project[];
};

export const GROUP_LABEL: Record<SearchResult["kind"], string> = {
  prompt: "指令",
  doc: "项目资料",
  note: "随手记",
  clip: "中转站",
  project: "项目",
};

export const GROUP_ORDER: SearchResult["kind"][] = ["prompt", "doc", "note", "clip", "project"];

export type ResultGroup = {
  kind: SearchResult["kind"];
  label: string;
  items: { result: SearchResult; index: number }[];
};

/** 指令搜索评分（沿用原面板规则） */
export function scorePrompt(p: Prompt, q: string): number {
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

/** 空查询时指令列表的默认次序：置顶 → 最近用过 → 手写顺序 → 标题 */
export function sortPrompts(list: Prompt[]): Prompt[] {
  return [...list].sort((a, b) => {
    if (a.pinned !== b.pinned) return Number(b.pinned) - Number(a.pinned);
    if (a.pinned && b.pinned) return a.order - b.order;
    const au = a.lastUsedAt > 0 ? 1 : 0;
    const bu = b.lastUsedAt > 0 ? 1 : 0;
    if (au !== bu) return bu - au;
    if (au && bu && a.lastUsedAt !== b.lastUsedAt) return b.lastUsedAt - a.lastUsedAt;
    return a.order - b.order || a.title.localeCompare(b.title, "zh");
  });
}

/** 多个词全部命中的包含判断（不区分大小写）；空查询视为全部命中 */
function matchesAll(query: string, fields: (string | undefined)[]): boolean {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!terms.length) return true;
  const hay = fields
    .filter((f): f is string => typeof f === "string" && f.length > 0)
    .join("\n")
    .toLowerCase();
  return terms.every((t) => hay.includes(t));
}

export function projectPaths(projects: Project[]): Map<string, string> {
  const map = new Map<string, string>();
  for (const row of projectTree(projects)) map.set(row.project.id, row.path);
  return map;
}

export function docKind(d: Doc): string {
  return (d.kind ?? "").trim() || "交接";
}

export function docProjectName(d: Doc, paths: Map<string, string>): string {
  if (!d.project) return "未归类";
  return paths.get(d.project) ?? (d.name || d.project);
}

/** 预览正文：正文为空时退回保存时的快照；两者都空返回空字符串 */
export function docPreviewText(d: Doc): string {
  if (d.body.trim()) return d.body;
  return d.snapshot ?? "";
}

export function clipProjectName(c: Clip, paths: Map<string, string>): string {
  if (!c.project) return "未归类";
  return paths.get(c.project) ?? c.project;
}

/** 中转站条目标题：截图显示「截图」，其他取正文首行 */
export function clipTitle(c: Clip): string {
  if (c.kind === "截图") return "截图";
  const first = (c.body ?? "")
    .split("\n")
    .map((l) => l.trim())
    .find(Boolean);
  if (first) return first.length > 40 ? first.slice(0, 40) + "…" : first;
  return c.kind || "空内容";
}

/** 时间戳 → YYYY-MM-DD HH:mm（本机时区）；无效时间返回空字符串 */
export function formatWhen(t: number): string {
  if (!Number.isFinite(t) || t <= 0) return "";
  const d = new Date(t);
  const pad = (n: number) => String(n).padStart(2, "0");
  return (
    d.getFullYear() +
    "-" +
    pad(d.getMonth() + 1) +
    "-" +
    pad(d.getDate()) +
    " " +
    pad(d.getHours()) +
    ":" +
    pad(d.getMinutes())
  );
}

export function matchPrompts(list: Prompt[], q: string): Prompt[] {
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

export function matchDocs(
  docs: Doc[],
  q: string,
  paths: Map<string, string>,
): { doc: Doc; projectName: string }[] {
  const hits: { doc: Doc; projectName: string }[] = [];
  for (const doc of docs) {
    const projectName = docProjectName(doc, paths);
    if (!matchesAll(q, [doc.title, doc.body, doc.path, doc.snapshot, docKind(doc), projectName])) continue;
    hits.push({ doc, projectName });
  }
  return hits.sort((a, b) => b.doc.time - a.doc.time).slice(0, PER_KIND_LIMIT);
}

export function matchNotes(
  notes: Note[],
  q: string,
  paths: Map<string, string>,
): { note: Note; title: string; projectName?: string }[] {
  const hits: { note: Note; title: string; projectName?: string }[] = [];
  for (const note of notes) {
    const title = summaryOf(note.body);
    const projectName = note.project ? paths.get(note.project) ?? note.project : undefined;
    const originName = note.originProject ? paths.get(note.originProject) ?? note.originProject : undefined;
    const assetNames = note.assets.map((a) => a.name).join(" ");
    if (!matchesAll(q, [title, plainText(note.body), projectName, originName, assetNames])) continue;
    hits.push({ note, title, projectName });
  }
  return hits.sort((a, b) => b.note.updatedAt - a.note.updatedAt).slice(0, PER_KIND_LIMIT);
}

export function matchClips(
  clips: Clip[],
  q: string,
  paths: Map<string, string>,
): { clip: Clip; projectName: string }[] {
  const hits: { clip: Clip; projectName: string }[] = [];
  for (const clip of clips) {
    const projectName = clipProjectName(clip, paths);
    if (!matchesAll(q, [clip.body, clip.kind, projectName])) continue;
    hits.push({ clip, projectName });
  }
  return hits.sort((a, b) => b.clip.time - a.clip.time).slice(0, PER_KIND_LIMIT);
}

export function matchProjects(
  projects: Project[],
  q: string,
): { project: Project; path: string }[] {
  return projectTree(projects)
    .filter((row) => matchesAll(q, [row.project.name, row.path]))
    .slice(0, PER_KIND_LIMIT)
    .map((row) => ({ project: row.project, path: row.path }));
}

/** 跨类型检索：按 指令 → 项目资料 → 随手记 → 中转站 → 项目 拼成扁平列表 */
export function searchAll(src: SearchSources): SearchResult[] {
  const q = src.query.trim();
  if (!q) return [];
  const paths = projectPaths(src.projects);
  const out: SearchResult[] = [];
  for (const p of matchPrompts(src.prompts, q)) {
    out.push({ kind: "prompt", key: "prompt:" + p.id, prompt: p });
  }
  for (const { doc, projectName } of matchDocs(src.docs, q, paths)) {
    out.push({ kind: "doc", key: "doc:" + doc.id, doc, projectName });
  }
  for (const { note, title, projectName } of matchNotes(src.notes, q, paths)) {
    out.push({ kind: "note", key: "note:" + note.id, note, title, projectName });
  }
  for (const { clip, projectName } of matchClips(src.clips, q, paths)) {
    out.push({ kind: "clip", key: "clip:" + clip.id, clip, projectName });
  }
  for (const { project, path } of matchProjects(src.projects, q)) {
    out.push({ kind: "project", key: "project:" + project.id, project, path });
  }
  return out;
}

/** 按类型分组渲染用；index 是扁平列表里的下标，和键盘选中保持一致 */
export function groupResults(results: SearchResult[]): ResultGroup[] {
  const groups: ResultGroup[] = [];
  const byKind = new Map<SearchResult["kind"], ResultGroup>();
  results.forEach((result, index) => {
    let group = byKind.get(result.kind);
    if (!group) {
      group = { kind: result.kind, label: GROUP_LABEL[result.kind], items: [] };
      byKind.set(result.kind, group);
      groups.push(group);
    }
    group.items.push({ result, index });
  });
  return groups.sort((a, b) => GROUP_ORDER.indexOf(a.kind) - GROUP_ORDER.indexOf(b.kind));
}
