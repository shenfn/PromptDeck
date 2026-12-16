import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { Note, Todo } from "./types";
import { ensureTaskMarkers, parseNoteTasks, toggleTaskInBody, type NoteTask } from "./noteText";
import { listNotes, saveNote, isConflict } from "./noteStore";

export function makeTaskId(): string {
  const buf = new Uint8Array(4);
  crypto.getRandomValues(buf);
  return Array.from(buf, (b) => b.toString(16).padStart(2, "0")).join("");
}

export async function loadTodos(): Promise<Todo[]> {
  return invoke<Todo[]>("todos_load");
}

export async function addTodo(text: string, project = ""): Promise<Todo> {
  return invoke<Todo>("todo_add", { text, project });
}

export async function updateTodo(
  id: string,
  patch: { done?: boolean; text?: string; project?: string },
): Promise<Todo> {
  return invoke<Todo>("todo_update", {
    id,
    done: patch.done ?? null,
    text: patch.text ?? null,
    project: patch.project ?? null,
  });
}

export async function removeTodo(id: string): Promise<void> {
  await invoke("todo_remove", { id });
}

export function onTodosChanged(fn: () => void): () => void {
  let disposed = false;
  let off: (() => void) | undefined;
  listen("todos-changed", () => fn()).then((f) => {
    if (disposed) f();
    else off = f;
  });
  return () => {
    disposed = true;
    off?.();
  };
}

export type NoteTaskRow = NoteTask & { noteTitle: string };

/** 汇总所有记录里的复选框任务（供待办列表展示） */
export function collectNoteTasks(notes: Note[], summarize: (note: Note) => string): NoteTaskRow[] {
  const rows: NoteTaskRow[] = [];
  for (const note of notes) {
    for (const t of parseNoteTasks(note.id, note.body)) {
      rows.push({ ...t, noteTitle: summarize(note) });
    }
  }
  return rows;
}

/**
 * 双向勾选：待办列表勾选记录里的任务 → 写回原稿
 * 版本冲突时用磁盘最新版本重试一次；仍冲突则抛出，界面提示用户
 */
export async function toggleNoteTask(
  note: Note,
  taskId: string,
  done: boolean | null,
): Promise<Note> {
  const apply = (base: Note) => {
    const normalized = ensureTaskMarkers(base.body, makeTaskId);
    const result = toggleTaskInBody(normalized.body, taskId, done, makeTaskId);
    if (!result.found) throw new Error("原稿里找不到这条任务，可能已被删除");
    return { ...base, body: result.body };
  };
  const next = apply(note);
  try {
    return await saveNote(next, note.revision);
  } catch (e) {
    if (!isConflict(e)) throw e;
    const fresh = (await listNotes()).find((n) => n.id === note.id);
    if (!fresh) throw new Error("原记录已被删除");
    const retry = apply(fresh);
    return saveNote(retry, fresh.revision);
  }
}
