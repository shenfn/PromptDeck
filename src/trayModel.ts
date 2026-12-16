/** 中转站筛选的纯逻辑（不碰 IndexedDB / DOM，可在 Node 里单测） */

export const TRAY_KINDS = ["全部", "文字", "链接", "截图", "收藏"] as const;

export const TRAY_PERIODS: { label: string; days: number }[] = [
  { label: "全部时间", days: 0 },
  { label: "今天", days: 1 },
  { label: "近 3 天", days: 3 },
  { label: "近 7 天", days: 7 },
  { label: "近 14 天", days: 14 },
  { label: "近 30 天", days: 30 },
];

export type TrayClipLike = {
  id: string;
  time: number;
  project: string;
  kind: string;
  body: string;
  star: boolean;
  /** 额外可搜的元数据（项目名、类型、日期等；截图没有正文时靠它按元数据查） */
  meta?: string;
};

export type TrayFilter = {
  kind: string;
  /** "*" 表示所有项目，否则按 projectIds 或 project 精确匹配 */
  project: string;
  /** 项目范围（包含下级项目时由调用方展开） */
  projectIds?: string[];
  periodDays: number;
  query: string;
};

export function periodCutoff(days: number, now: number): number {
  if (!days || days <= 0) return 0;
  if (days === 1) {
    const d = new Date(now);
    d.setHours(0, 0, 0, 0);
    return d.getTime();
  }
  return now - days * 86400000;
}

export function clipMatches(clip: TrayClipLike, f: TrayFilter, now: number): boolean {
  if (f.kind === "收藏") {
    if (!clip.star) return false;
  } else if (f.kind !== "全部" && clip.kind !== f.kind) {
    return false;
  }
  if (f.project !== "*") {
    const ok = f.projectIds ? f.projectIds.includes(clip.project) : clip.project === f.project;
    if (!ok) return false;
  }
  const cutoff = periodCutoff(f.periodDays, now);
  if (cutoff && clip.time < cutoff) return false;
  const q = f.query.trim().toLowerCase();
  if (q) {
    const hay = `${clip.body}\n${clip.meta ?? ""}`.toLowerCase();
    if (!hay.includes(q)) return false;
  }
  return true;
}

export function filterClips<T extends TrayClipLike>(clips: T[], f: TrayFilter, now: number): T[] {
  return clips.filter((c) => clipMatches(c, f, now));
}

export function countByKind<T extends TrayClipLike>(clips: T[], kind: string): number {
  if (kind === "全部") return clips.length;
  if (kind === "收藏") return clips.filter((c) => c.star).length;
  return clips.filter((c) => c.kind === kind).length;
}

export function isFiltered(f: TrayFilter): boolean {
  return f.kind !== "全部" || f.project !== "*" || f.periodDays !== 0 || f.query.trim() !== "";
}
