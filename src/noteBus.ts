/**
 * 同一窗口内随手记编辑器与中转站之间的轻量消息通道
 * - 中转站（Tray）只发命令，不直接改记录；真正的保存、插图、撤销由 NoteEditor 负责
 */

export type InsertCommand =
  | { type: "text"; text: string }
  | { type: "image"; mime: string; base64: string; alt?: string };

export type NoteCommand =
  | InsertCommand
  | {
      type: "new-note";
      project?: string;
      originProject?: string;
      source?: string;
      first?: InsertCommand;
    };

type Listener = (cmd: NoteCommand) => void;
const listeners = new Set<Listener>();

export function onNoteCommand(fn: Listener): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

export function sendNoteCommand(cmd: NoteCommand): void {
  for (const fn of Array.from(listeners)) {
    try {
      fn(cmd);
    } catch (e) {
      console.error("note command failed", e);
    }
  }
}

/** 往当前随手记光标处插入文字或图片 */
export function sendInsert(cmd: InsertCommand): void {
  sendNoteCommand(cmd);
}

// ---------- 中转站拖放：拖动开始时由 Tray 登记，编辑器 drop 时读取 ----------
let draggedClip: InsertCommand | null = null;

export function setDraggedClip(cmd: InsertCommand | null): void {
  draggedClip = cmd;
}

export function getDraggedClip(): InsertCommand | null {
  return draggedClip;
}
