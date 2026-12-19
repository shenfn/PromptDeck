/**
 * 随手记的 Live Preview（编辑时看效果）：隐藏 Markdown 语法符号、给内容上样式、
 * 把 [ ] / [x] 画成可点的方框、把 <!--td:xxx--> 隐形任务标记藏起来。
 *
 * 规则（跟 Obsidian 一样）：
 * - 光标所在的**行**显示源码（方便改），其他行隐藏语法符号只看样式；
 * - 复选框始终画成方框（点一下直接切换 [ ] ↔ [x]）；
 * - 任务 ID 注释平时藏起来，只有光标碰到它时才显形（避免误改）。
 *
 * 装饰（Decoration）只是「画成什么样」，**不改正文** —— 正文永远是 Markdown 原文。
 */
import { syntaxTree } from "@codemirror/language";
import type { EditorState, Range } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, WidgetType, type DecorationSet, type ViewUpdate } from "@codemirror/view";

const TD_COMMENT_RE = /^\s*<!--\s*td:[A-Za-z0-9]+\s*-->\s*$/;

/** 光标所在的行号集合（选区跨行时整段都算） */
function activeLines(state: EditorState): Set<number> {
  const out = new Set<number>();
  for (const r of state.selection.ranges) {
    const a = state.doc.lineAt(r.from).number;
    const b = state.doc.lineAt(r.to).number;
    for (let n = a; n <= b; n++) out.add(n);
  }
  return out;
}

/** 可点的复选框 */
class TaskBox extends WidgetType {
  constructor(
    readonly checked: boolean,
    readonly from: number,
    readonly to: number,
  ) {
    super();
  }
  eq(other: TaskBox): boolean {
    return other.checked === this.checked && other.from === this.from && other.to === this.to;
  }
  toDOM(view: EditorView): HTMLElement {
    const box = document.createElement("span");
    box.className = "cm-task-box" + (this.checked ? " is-done" : "");
    box.setAttribute("role", "checkbox");
    box.setAttribute("aria-checked", String(this.checked));
    box.textContent = this.checked ? "✓" : "";
    // mousedown 阻止默认：点框不抢焦点、不移光标
    box.addEventListener("mousedown", (e) => e.preventDefault());
    box.addEventListener("click", (e) => {
      e.preventDefault();
      const insert = this.checked ? "[ ]" : "[x]";
      view.dispatch({ changes: { from: this.from, to: this.to, insert } });
    });
    return box;
  }
  ignoreEvent(): boolean {
    return true;
  }
}

/** 普通无序列表的项目符号 */
class Bullet extends WidgetType {
  eq(): boolean {
    return true;
  }
  toDOM(): HTMLElement {
    const el = document.createElement("span");
    el.className = "cm-list-bullet";
    el.textContent = "•";
    return el;
  }
  ignoreEvent(): boolean {
    return true;
  }
}

const bulletWidget = new Bullet();

function build(view: EditorView): { deco: DecorationSet; atomic: DecorationSet } {
  const state = view.state;
  const doc = state.doc;
  const active = activeLines(state);
  const onActive = (pos: number) => active.has(doc.lineAt(pos).number);

  const decos: Range<Decoration>[] = [];
  const atomics: Range<Decoration>[] = [];
  const quotedLines = new Set<number>();

  /** 藏掉一段源码（光标不能停进去） */
  const hide = (from: number, to: number) => {
    if (to <= from) return;
    decos.push(Decoration.replace({}).range(from, to));
    atomics.push(Decoration.replace({}).range(from, to));
  };
  const mark = (from: number, to: number, cls: string) => {
    if (to > from) decos.push(Decoration.mark({ class: cls }).range(from, to));
  };
  const spaceAfter = (pos: number) => (doc.sliceString(pos, pos + 1) === " " ? pos + 1 : pos);
  const replaceWith = (from: number, to: number, widget: WidgetType) => {
    decos.push(Decoration.replace({ widget }).range(from, to));
    atomics.push(Decoration.replace({}).range(from, to));
  };

  const tree = syntaxTree(state);

  for (const { from, to } of view.visibleRanges) {
    tree.iterate({
      from,
      to,
      enter: (node) => {
        switch (node.name) {
          // ---------- 标题 ----------
          case "ATXHeading1":
          case "ATXHeading2":
          case "ATXHeading3":
          case "ATXHeading4":
          case "ATXHeading5":
          case "ATXHeading6": {
            const level = Number(node.name.slice(-1));
            const markNode = node.node.getChild("HeaderMark");
            const start = markNode ? spaceAfter(markNode.to) : node.from;
            mark(start, node.to, `cm-md-h${Math.min(level, 3)}`);
            break;
          }
          case "HeaderMark": {
            if (!onActive(node.from)) hide(node.from, spaceAfter(node.to));
            break;
          }

          // ---------- 粗体 / 斜体 ----------
          case "StrongEmphasis": {
            const first = node.node.firstChild;
            const last = node.node.lastChild;
            if (first?.name === "EmphasisMark" && last?.name === "EmphasisMark") {
              mark(first.to, last.from, "cm-md-strong");
            }
            break;
          }
          case "Emphasis": {
            const first = node.node.firstChild;
            const last = node.node.lastChild;
            if (first?.name === "EmphasisMark" && last?.name === "EmphasisMark") {
              mark(first.to, last.from, "cm-md-em");
            }
            break;
          }
          case "EmphasisMark": {
            if (!onActive(node.from)) hide(node.from, node.to);
            break;
          }

          // ---------- 行内代码 ----------
          case "InlineCode": {
            const first = node.node.firstChild;
            const last = node.node.lastChild;
            if (first?.name === "CodeMark" && last?.name === "CodeMark") {
              mark(first.to, last.from, "cm-md-code");
            }
            break;
          }
          case "CodeMark": {
            if (node.node.parent?.name === "InlineCode" && !onActive(node.from)) hide(node.from, node.to);
            break;
          }

          // ---------- 引用 ----------
          case "QuoteMark": {
            if (!onActive(node.from)) hide(node.from, spaceAfter(node.to));
            break;
          }
          case "Blockquote": {
            const a = doc.lineAt(node.from).number;
            const b = doc.lineAt(Math.min(node.to, doc.length)).number;
            for (let n = a; n <= b; n++) {
              if (quotedLines.has(n)) continue;
              quotedLines.add(n);
              decos.push(Decoration.line({ class: "cm-md-quote" }).range(doc.line(n).from));
            }
            break;
          }

          // ---------- 列表 / 待办 ----------
          case "ListItem": {
            const item = node.node;
            const lm = item.getChild("ListMark");
            const task = item.getChild("Task");
            if (lm && task) {
              // 待办条目：把 "- " 整段藏掉，只留复选框
              hide(lm.from, task.from);
            } else if (lm && item.parent?.name === "BulletList") {
              // 普通列表：换成圆点
              replaceWith(lm.from, lm.to, bulletWidget);
            }
            break;
          }
          case "TaskMarker": {
            const checked = /x/i.test(doc.sliceString(node.from, node.to));
            replaceWith(node.from, node.to, new TaskBox(checked, node.from, node.to));
            break;
          }
          case "Task": {
            // 已完成的任务：正文变淡 + 删除线
            const taskNode = node.node;
            const marker = taskNode.getChild("TaskMarker");
            if (!marker) break;
            const checked = /x/i.test(doc.sliceString(marker.from, marker.to));
            if (!checked) break;
            const comment = taskNode.getChild("Comment");
            mark(marker.to, comment ? comment.from : node.to, "cm-task-done");
            break;
          }

          // ---------- 隐形任务 ID 注释 ----------
          case "Comment":
          case "CommentBlock": {
            const text = doc.sliceString(node.from, node.to);
            if (!TD_COMMENT_RE.test(text)) break; // 只藏 td 标记，人写的注释不动
            const touched = state.selection.ranges.some((r) => r.from <= node.to && r.to >= node.from);
            if (!touched) hide(node.from, node.to);
            break;
          }
        }
      },
    });
  }

  return { deco: Decoration.set(decos, true), atomic: Decoration.set(atomics, true) };
}

class LivePreview {
  deco: DecorationSet;
  atomic: DecorationSet;
  constructor(view: EditorView) {
    const r = build(view);
    this.deco = r.deco;
    this.atomic = r.atomic;
  }
  update(u: ViewUpdate) {
    if (u.docChanged || u.selectionSet || u.viewportChanged) {
      const r = build(u.view);
      this.deco = r.deco;
      this.atomic = r.atomic;
    }
  }
}

export const livePreview = ViewPlugin.fromClass(LivePreview, {
  decorations: (v) => v.deco,
});

/** 藏起来的源码、复选框都设为原子区间：光标不会掉进去 */
export const livePreviewAtomic = EditorView.atomicRanges.of(
  (view) => view.plugin(livePreview)?.atomic ?? Decoration.none,
);
