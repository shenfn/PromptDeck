export type Prompt = {
  id: string;
  title: string;
  category: string;
  tags: string[];
  pinned: boolean;
  order: number;
  shortcut: string;
  body: string;
  useCount: number;
  lastUsedAt: number;
  file: string;
};

export type PlatformPaths = {
  workspace: string;
  contextPaths: string[];
};

export type ProjectPaths = {
  windows: PlatformPaths;
  macos: PlatformPaths;
};

export type Project = {
  parentId?: string;
  notes?: string[];
  id: string;
  name: string;
  paths: ProjectPaths;
};

export type RenderCtx = {
  platform: string;
  clipboard: string;
  date: string;
  activeProjectId: string;
  project: { id: string; name: string } | null;
  workspace: string;
  context: string;
  sharedDir: string;
};

export type RenderCtxRaw = Omit<RenderCtx, "date">;

// ============ 随手记 / 待办 / 偏好设置 ============

export type NoteAsset = {
  id: string;
  name: string;
  mime: string;
};

export type Note = {
  id: string;
  revision: number;
  createdAt: number;
  updatedAt: number;
  /** 用户确认归属的项目；空字符串表示未归类 */
  project: string;
  /** 新建当时的当前项目，只作为可选归属建议，不自动归类 */
  originProject: string;
  /** 来源上下文：wheel / workbench / tray / project 等 */
  source: string;
  body: string;
  assets: NoteAsset[];
};

export type Todo = {
  id: string;
  text: string;
  done: boolean;
  project: string;
  createdAt: number;
  doneAt: number;
};

export type WheelFunction =
  | "switch-project"
  | "project-docs"
  | "note"
  | "todo"
  | "workbench"
  | "tray"
  | "prompts"
  | "handoff"
  | "composer"
  | "search"
  | "manager";

export type Prefs = {
  wheel?: { directions?: WheelFunction[]; pinnedProjects?: string[] };
  recentProjects?: string[];
  [key: string]: unknown;
};

export type Draft = {
  id: string;
  file: string;
  title: string;
  category: string;
  tagsText: string;
  pinned: boolean;
  order: string;
  shortcut: string;
  body: string;
};

export const EMPTY_DRAFT: Draft = {
  id: "",
  file: "",
  title: "",
  category: "",
  tagsText: "",
  pinned: false,
  order: "999",
  shortcut: "",
  body: "",
};

export function toDraft(p: Prompt): Draft {
  return {
    id: p.id,
    file: p.file,
    title: p.title,
    category: p.category,
    tagsText: p.tags.join(", "),
    pinned: p.pinned,
    order: String(p.order),
    shortcut: p.shortcut || "",
    body: p.body,
  };
}
