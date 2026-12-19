/**
 * 随手记正文的纯文本工具（不依赖 DOM / React，方便单元测试）
 * 正文是 Markdown；图片引用写作 ![说明](note-asset://<附件ID>)
 * 复选框行带有隐形任务标记 <!--td:8位ID-->，让待办能稳定找回原稿里的同一行
 */

export const ASSET_RE = /!\[([^\]]*)\]\(note-asset:\/\/([0-9a-fA-F-]{36})\)/g;
const TASK_LINE_RE = /^(\s*)[-*+]\s+\[([ xX])\]\s+(.*)$/;
const TASK_MARKER_END_RE = /(?:\s*)<!--\s*td:([A-Za-z0-9]{6,16})\s*-->\s*$/;
const ANY_TASK_MARKER_RE = /\s*<!--\s*td:[A-Za-z0-9]{6,16}\s*-->/g;

export type ParsedTaskLine = {
  indent: string;
  checked: boolean;
  text: string;
  id: string;
};

export type NoteTask = {
  id: string;
  text: string;
  done: boolean;
  /** 在所属记录正文中的行号（从 0 开始） */
  line: number;
  noteId: string;
};

export function parseTaskLine(line: string): ParsedTaskLine | null {
  const m = TASK_LINE_RE.exec(line);
  if (!m) return null;
  let rest = m[3];
  let id = "";
  const mk = TASK_MARKER_END_RE.exec(rest);
  if (mk) {
    id = mk[1];
    rest = rest.slice(0, mk.index);
  }
  return { indent: m[1], checked: m[2].toLowerCase() === "x", text: rest.trim(), id };
}

export function formatTaskLine(t: ParsedTaskLine): string {
  const box = t.checked ? "x" : " ";
  const marker = t.id ? ` <!--td:${t.id}-->` : "";
  return `${t.indent}- [${box}] ${t.text}${marker}`;
}

/** 去掉任务隐形标记（显示与复制时不能让人看到） */
export function stripTaskMarkers(body: string): string {
  return body.replace(ANY_TASK_MARKER_RE, "");
}

/**
 * 给所有复选框行补上稳定任务 ID（已有标记保持不变）
 * makeId 返回 6~16 位字母数字
 */
export function ensureTaskMarkers(body: string, makeId: () => string): { body: string; changed: boolean } {
  const seen = new Set<string>();
  const lines = body.split("\n");
  let changed = false;
  const out = lines.map((line) => {
    const t = parseTaskLine(line);
    if (!t) return line;
    let id = t.id;
    if (!id || seen.has(id)) {
      let tries = 0;
      do {
        id = makeId();
        tries++;
      } while ((seen.has(id) || !id) && tries < 20);
      changed = true;
    }
    seen.add(id);
    const next = formatTaskLine({ ...t, id });
    if (next !== line) changed = true;
    return next;
  });
  return { body: changed ? out.join("\n") : body, changed };
}

/** 从一份记录里解析出复选框任务（保存过的记录应已有标记；没有时用行号派生的临时 ID） */
export function parseNoteTasks(noteId: string, body: string): NoteTask[] {
  const out: NoteTask[] = [];
  body.split("\n").forEach((line, index) => {
    const t = parseTaskLine(line);
    if (!t) return;
    out.push({
      id: t.id || `auto-${noteId.slice(0, 8)}-${index}`,
      text: t.text,
      done: t.checked,
      line: index,
      noteId,
    });
  });
  return out;
}

/** 找到任务所在行号（找不到返回 -1） */
export function findTaskLine(body: string, taskId: string): number {
  const lines = body.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const t = parseTaskLine(lines[i]);
    if (t?.id === taskId) return i;
  }
  return -1;
}

export type ToggleResult = { body: string; found: boolean; done: boolean };

/** 把某一行复选框改成指定状态（不传 done 则翻转）；行内有原文没标记时补上标记 */
export function toggleTaskInBody(
  body: string,
  taskId: string,
  done: boolean | null,
  makeId: () => string,
): ToggleResult {
  let lines = body.split("\n");
  let target = -1;
  for (let i = 0; i < lines.length; i++) {
    const t = parseTaskLine(lines[i]);
    if (t && t.id === taskId) {
      target = i;
      break;
    }
  }
  // 传入的是临时 auto- id（还没落盘的标记）：按行号兜底
  if (target < 0) {
    const m = /^auto-[0-9a-fA-F-]{8}-(\d+)$/.exec(taskId);
    if (m) {
      const line = Number(m[1]);
      if (lines[line] !== undefined && parseTaskLine(lines[line])) target = line;
    }
  }
  if (target < 0) {
    // 可能整篇还没补标记，先补一遍再找
    const fixed = ensureTaskMarkers(body, makeId);
    lines = fixed.body.split("\n");
    for (let i = 0; i < lines.length; i++) {
      const t = parseTaskLine(lines[i]);
      if (t && t.id === taskId) {
        target = i;
        break;
      }
    }
  }
  if (target < 0) return { body, found: false, done: false };
  const parsed = parseTaskLine(lines[target])!;
  const nextDone = done === null ? !parsed.checked : done;
  let id = parsed.id;
  if (!id) {
    do {
      id = makeId();
    } while (!id);
  }
  lines[target] = formatTaskLine({ ...parsed, checked: nextDone, id });
  return { body: lines.join("\n"), found: true, done: nextDone };
}

/** 记录里引用的图片附件 ID（按出现顺序去重） */
export function assetIdsIn(body: string): string[] {
  const ids: string[] = [];
  for (const m of body.matchAll(ASSET_RE)) {
    if (!ids.includes(m[2])) ids.push(m[2]);
  }
  return ids;
}

/** 第一条非空行做摘要；纯图有占位标题；空白草稿也给出提示 */
export function summaryOf(body: string): string {
  const text = plainText(body).replace(/\[图片[^\]]*\]/g, "");
  const first = text
    .split("\n")
    .map((l) => l.trim())
    .find(Boolean);
  if (first) return first.length > 40 ? first.slice(0, 40) + "…" : first;
  if (assetIdsIn(body).length) return "图片记录";
  return "空白草稿";
}

function inlinePlain(s: string): string {
  return s
    .replace(ASSET_RE, (_m, alt) => (alt ? `[图片：${alt}]` : "[图片]"))
    .replace(/!\[([^\]]*)\]\(([^)]+)\)/g, (_m, alt, url) => `[图片：${alt || url}]`)
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_m, text, url) =>
      text === url || url.startsWith("note-asset:") ? text : `${text} (${url})`,
    )
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/~~([^~]+)~~/g, "$1");
}

/** 复制到其他应用用的纯文字版本：去掉 Markdown 记号与任务隐形标记 */
export function plainText(body: string): string {
  return stripTaskMarkers(body)
    .split("\n")
    .map((line) => {
      const t = parseTaskLine(line);
      if (t) return `${t.indent}${t.checked ? "☑" : "☐"} ${inlinePlain(t.text)}`;
      if (/^\s*```/.test(line)) return "";
      const heading = /^(\s*)#{1,6}\s+(.*)$/.exec(line);
      if (heading) return heading[1] + inlinePlain(heading[2]);
      const quote = /^(\s*)>\s?(.*)$/.exec(line);
      if (quote) return quote[1] + inlinePlain(quote[2]);
      return inlinePlain(line);
    })
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trimEnd();
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/**
 * 生成写剪贴板的富文本（图片用 data URL 嵌入）
 * 跨应用兼容性因目标程序而异：目标不接受 HTML 时一般会自动退回纯文字
 */
export function toRichHtml(body: string, resolveAsset: (id: string) => string | undefined): string {
  const img = (alt: string, id: string) => {
    const url = resolveAsset(id);
    if (url) return `<img src="${url}" alt="${escapeHtml(alt)}" style="max-width:100%">`;
    return escapeHtml(`[图片${alt ? "：" + alt : ""}]`);
  };
  const inlineHtml = (s: string) =>
    escapeHtml(s)
      .replace(/!\[([^\]]*)\]\(note-asset:\/\/([0-9a-fA-F-]{36})\)/g, (_m, alt, id) => img(alt, id))
      .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
      .replace(/`([^`]+)`/g, "<code>$1</code>");
  const parts: string[] = [];
  for (const raw of stripTaskMarkers(body).split("\n")) {
    const line = raw.trimEnd();
    const t = parseTaskLine(line);
    if (t) {
      parts.push(`<p>${t.checked ? "☑" : "☐"} ${inlineHtml(t.text)}</p>`);
      continue;
    }
    const heading = /^\s*#{1,6}\s+(.*)$/.exec(line);
    if (heading) {
      parts.push(`<h3>${inlineHtml(heading[1])}</h3>`);
      continue;
    }
    if (!line.trim()) {
      parts.push("<br>");
      continue;
    }
    // 纯图片行直接把 data URL 放进 img，避免 HTML 转义破坏 URL
    const only = /^\s*!\[([^\]]*)\]\(note-asset:\/\/([0-9a-fA-F-]{36})\)\s*$/.exec(line);
    if (only) {
      parts.push(`<p>${img(only[1], only[2])}</p>`);
      continue;
    }
    parts.push(`<p>${inlineHtml(line)}</p>`);
  }
  return `<div>${parts.join("")}</div>`;
}

export type EditState = { body: string; start: number; end: number };

export function clampSel(body: string, start: number, end: number): [number, number] {
  const len = body.length;
  const s = Math.max(0, Math.min(start, len));
  const e = Math.max(s, Math.min(end, len));
  return [s, e];
}

/** 在光标处插入或替换选区 */
export function insertAt(state: EditState, snippet: string): EditState {
  const [s, e] = clampSel(state.body, state.start, state.end);
  const body = state.body.slice(0, s) + snippet + state.body.slice(e);
  const caret = s + snippet.length;
  return { body, start: caret, end: caret };
}

/** 用前后记号包住选区；没有选区时插入记号并把光标放中间 */
export function wrapSelection(state: EditState, before: string, after: string): EditState {
  const [s, e] = clampSel(state.body, state.start, state.end);
  const picked = state.body.slice(s, e);
  const body = state.body.slice(0, s) + before + picked + after + state.body.slice(e);
  return { body, start: s + before.length, end: s + before.length + picked.length };
}

/** 在当前行行首加/去 Markdown 前缀（标题、列表） */
export function toggleLinePrefix(state: EditState, prefix: string): EditState {
  const [s] = clampSel(state.body, state.start, state.end);
  const lineStart = state.body.lastIndexOf("\n", s - 1) + 1;
  const lineEndIdx = state.body.indexOf("\n", lineStart);
  const lineEnd = lineEndIdx < 0 ? state.body.length : lineEndIdx;
  const line = state.body.slice(lineStart, lineEnd);
  if (line.startsWith(prefix)) {
    return {
      body: state.body.slice(0, lineStart) + line.slice(prefix.length) + state.body.slice(lineEnd),
      start: Math.max(lineStart, state.start - prefix.length),
      end: Math.max(lineStart, state.end - prefix.length),
    };
  }
  return {
    body: state.body.slice(0, lineStart) + prefix + line + state.body.slice(lineEnd),
    start: state.start + prefix.length,
    end: state.end + prefix.length,
  };
}

const INDENT = "  ";

/**
 * Tab / Shift+Tab 缩进。
 * 有选区且跨多行时：整块每行加/去缩进；否则在光标处插入/删除缩进。
 * 缩进统一用两个空格（和 Markdown 列表的子项对齐习惯一致）。
 */
export function indentSelection(state: EditState, outdent: boolean): EditState {
  const [s, e] = clampSel(state.body, state.start, state.end);
  const lineStart = state.body.lastIndexOf("\n", s - 1) + 1;
  const multiline = state.body.slice(s, e).includes("\n");

  if (!multiline) {
    if (!outdent) {
      // 缩进是行首行为：把缩进插到行首，而不是光标处
      const body = state.body.slice(0, lineStart) + INDENT + state.body.slice(lineStart);
      return {
        body,
        start: s + INDENT.length,
        end: e + INDENT.length,
      };
    }
    // 往回删：行首有缩进就整块去掉，否则删光标前一个空格
    if (state.body.slice(lineStart, lineStart + INDENT.length) === INDENT) {
      return {
        body: state.body.slice(0, lineStart) + state.body.slice(lineStart + INDENT.length),
        start: Math.max(lineStart, s - INDENT.length),
        end: Math.max(lineStart, e - INDENT.length),
      };
    }
    const before = state.body.slice(Math.max(lineStart, s - 1), s);
    const drop = before === " " ? 1 : 0;
    if (!drop) return state;
    return {
      body: state.body.slice(0, s - drop) + state.body.slice(s),
      start: s - drop,
      end: Math.max(s - drop, e - drop),
    };
  }

  // 多行：对选区覆盖的每一行做同样处理，并保持选区范围
  const lastLineEnd = (() => {
    const idx = state.body.indexOf("\n", e);
    return idx < 0 ? state.body.length : idx;
  })();
  const block = state.body.slice(lineStart, lastLineEnd);
  const lines = block.split("\n");
  let totalDelta = 0;
  const next = lines.map((line) => {
    if (outdent) {
      const drop = line.startsWith(INDENT) ? INDENT.length : line.startsWith(" ") ? 1 : 0;
      totalDelta -= drop;
      return line.slice(drop);
    }
    totalDelta += INDENT.length;
    return INDENT + line;
  });
  const body = state.body.slice(0, lineStart) + next.join("\n") + state.body.slice(lastLineEnd);
  // 起点所在行的缩进变化量：决定光标要不要跟着移
  const startLineIdx = state.body.slice(lineStart, s).split("\n").length - 1;
  const startLineOld = lines[startLineIdx] ?? "";
  const startLineNew = next[startLineIdx] ?? "";
  const atLineStart = s === 0 || state.body[s - 1] === "\n";
  // 光标就在行首时，缩进加在它前面，光标保持行首；否则跟随缩进偏移
  const startDelta = atLineStart ? 0 : startLineNew.length - startLineOld.length;
  return {
    body,
    start: Math.max(lineStart, s + startDelta),
    end: Math.max(lineStart, e + totalDelta),
  };
}

/** 把一段文本转成 Markdown 引用片段（多为图片） */
export function markdownImage(alt: string, assetId: string): string {
  const safe = alt.replace(/[\[\]\n]/g, " ").trim() || "图片";
  return `![${safe}](note-asset://${assetId})`;
}

/** 从 data URL 或裸 base64 里取 MIME 与 base64 数据 */
export function splitDataUrl(input: string): { mime: string; base64: string } | null {
  const m = /^data:([^;,]+);base64,(.*)$/s.exec(input);
  if (m) return { mime: m[1], base64: m[2] };
  if (/^[A-Za-z0-9+/=\s]+$/.test(input) && input.length > 16) {
    return { mime: "image/png", base64: input.replace(/\s+/g, "") };
  }
  return null;
}
