import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { Note, NoteAsset } from "./types";

/** 新建一份空记录（还没有落盘）；空白草稿不写盘，避免反复产生空记录 */
export function blankNote(originProject = "", source = ""): Note {
  const now = Date.now();
  return {
    id: crypto.randomUUID(),
    revision: 0,
    createdAt: now,
    updatedAt: now,
    project: "",
    originProject,
    source,
    body: "",
    assets: [],
  };
}

export function isBlank(note: Pick<Note, "body" | "assets">): boolean {
  return !note.body.trim() && note.assets.length === 0;
}

export async function listNotes(): Promise<Note[]> {
  const rows = await invoke<Note[]>("notes_list");
  return rows.sort((a, b) => b.updatedAt - a.updatedAt);
}

/** 保存并递增版本；baseRevision 不一致时抛出 "conflict:<当前版本>" */
export async function saveNote(note: Note, baseRevision = note.revision): Promise<Note> {
  return invoke<Note>("note_save", { note, baseRevision });
}

export async function deleteNote(id: string): Promise<void> {
  await invoke("note_delete", { id });
}

export function isConflict(e: unknown): boolean {
  return String(e).includes("conflict:");
}

export function conflictRevision(e: unknown): number {
  const m = String(e).match(/conflict:(\d+)/);
  return m ? Number(m[1]) : 0;
}

export async function saveAsset(_noteId: string, mime: string, base64: string): Promise<NoteAsset> {
  return invoke<NoteAsset>("note_asset_save", { noteId: _noteId, mime, data: base64 });
}

/** 图片附件读取（带内存缓存，转成 data URL 供 <img> 使用） */
const assetCache = new Map<string, string>();
const assetPending = new Map<string, Promise<string>>();

export function cachedAsset(id: string): string | undefined {
  return assetCache.get(id);
}

export function assetUrl(id: string): Promise<string> {
  const hit = assetCache.get(id);
  if (hit) return Promise.resolve(hit);
  const pending = assetPending.get(id);
  if (pending) return pending;
  const req = invoke<{ mime: string; data: string }>("note_asset_read", { id })
    .then((r) => {
      const url = `data:${r.mime};base64,${r.data}`;
      assetCache.set(id, url);
      return url;
    })
    .finally(() => assetPending.delete(id));
  assetPending.set(id, req);
  return req;
}

/** 监听记录变化（跨窗口），返回取消函数 */
export function onNotesChanged(fn: (id?: string) => void): () => void {
  let disposed = false;
  let off: (() => void) | undefined;
  listen<unknown>("notes-changed", (ev) => {
    const payload = ev.payload;
    fn(typeof payload === "string" ? payload : undefined);
  }).then((f) => {
    if (disposed) f();
    else off = f;
  });
  return () => {
    disposed = true;
    off?.();
  };
}
