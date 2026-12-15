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
