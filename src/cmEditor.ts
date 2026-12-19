/**
 * CodeMirror 6 的一层薄封装，给 NoteEditor 用。
 *
 * 约定（最容易踩坑的地方）：
 * - 正文由 CodeMirror 自己持有（它不管 React），React 那边的 draft.body 只是镜像；
 * - 用户敲键盘 → onChange 把新正文同步给 React；
 * - 程序改正文（撤销重做 / 切换记录 / 补任务标记 / 冲突覆盖）→ 由 NoteEditor 调 setDoc；
 * - 两者靠「字符串相等就跳过」去重，所以不会出现来回写法打架、光标乱跳。
 */
import { Compartment, EditorState, EditorSelection, Prec } from "@codemirror/state";
import { EditorView, placeholder as cmPlaceholder } from "@codemirror/view";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { livePreview, livePreviewAtomic } from "./cmLivePreview";

export type CmSel = { start: number; end: number };

export type CmEditorOptions = {
  doc: string;
  placeholder?: string;
  editable?: boolean;
  /** 正文变了（用户输入或 dispatch 都会触发，调用方自己按 draftRef 去重） */
  onChange: (doc: string) => void;
  onSelection: (sel: CmSel) => void;
  /** 返回 true 表示这个按键已处理（会 preventDefault，不再走浏览器默认行为） */
  onKey: (e: KeyboardEvent, view: EditorView) => boolean;
  /** 返回 true 表示已处理 */
  onPaste: (e: ClipboardEvent, view: EditorView) => boolean;
  onCompositionStart?: () => void;
  onCompositionEnd?: () => void;
  onFocus?: () => void;
  onBlur?: () => void;
};

export type CmEditor = {
  view: EditorView;
  getDoc(): string;
  setDoc(text: string): void;
  getSelection(): CmSel;
  setSelection(start: number, end: number): void;
  focus(): void;
  isEditable(): boolean;
  setEditable(on: boolean): void;
  scrollTop(): number;
  setScrollTop(v: number): void;
  /** 把 pos 所在行滚到视口中间 */
  scrollToCenter(pos: number): void;
  destroy(): void;
};

export function createEditor(parent: HTMLElement, opts: CmEditorOptions): CmEditor {
  const editableComp = new Compartment();
  const editableExtensions = (on: boolean) => [EditorView.editable.of(on), EditorState.readOnly.of(!on)];
  let editableOn = opts.editable ?? true;

  const view = new EditorView({
    parent,
    state: EditorState.create({
      doc: opts.doc,
      extensions: [
        EditorState.tabSize.of(4),
        EditorView.lineWrapping,
        editableComp.of(editableExtensions(editableOn)),
        opts.placeholder ? cmPlaceholder(opts.placeholder) : [],
        EditorView.contentAttributes.of({
          spellcheck: "false",
          autocorrect: "off",
          autocapitalize: "off",
          translate: "no",
        }),
        markdown({ base: markdownLanguage }),
        livePreview,
        livePreviewAtomic,
        Prec.highest(
          EditorView.domEventHandlers({
            keydown(event, v) {
              return opts.onKey(event, v);
            },
            paste(event, v) {
              return opts.onPaste(event, v);
            },
            // 拖拽统一交给外层 div 的 onDrop（React）处理；
            // 这里先一步把事件挡下，避免 CodeMirror 自己再插一遍
            drop(event) {
              event.preventDefault();
              return true;
            },
          }),
        ),
        EditorView.updateListener.of((u) => {
          if (u.docChanged) opts.onChange(u.state.doc.toString());
          if (u.docChanged || u.selectionSet) {
            const r = u.state.selection.main;
            opts.onSelection({ start: r.from, end: r.to });
          }
        }),
      ],
    }),
  });

  // IME / 焦点事件直接挂在可编辑元素上（CodeMirror 没有对应的回调）
  const content = view.contentDOM;
  const onCompStart = () => opts.onCompositionStart?.();
  const onCompEnd = () => opts.onCompositionEnd?.();
  const onFocus = () => opts.onFocus?.();
  const onBlur = () => opts.onBlur?.();
  content.addEventListener("compositionstart", onCompStart);
  content.addEventListener("compositionend", onCompEnd);
  content.addEventListener("focus", onFocus);
  content.addEventListener("blur", onBlur);

  return {
    view,
    getDoc: () => view.state.doc.toString(),
    setDoc(text) {
      if (text === view.state.doc.toString()) return;
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } });
    },
    getSelection() {
      const r = view.state.selection.main;
      return { start: r.from, end: r.to };
    },
    setSelection(start, end) {
      const len = view.state.doc.length;
      const s = Math.max(0, Math.min(start, len));
      const e = Math.max(s, Math.min(end, len));
      view.dispatch({ selection: EditorSelection.single(s, e) });
    },
    focus() {
      view.focus();
    },
    isEditable: () => editableOn,
    setEditable(on) {
      if (on === editableOn) return;
      editableOn = on;
      view.dispatch({ effects: editableComp.reconfigure(editableExtensions(on)) });
    },
    scrollTop: () => view.scrollDOM.scrollTop,
    setScrollTop(v) {
      view.scrollDOM.scrollTop = v;
    },
    scrollToCenter(pos) {
      view.dispatch({ effects: EditorView.scrollIntoView(pos, { y: "center" }) });
    },
    destroy() {
      content.removeEventListener("compositionstart", onCompStart);
      content.removeEventListener("compositionend", onCompEnd);
      content.removeEventListener("focus", onFocus);
      content.removeEventListener("blur", onBlur);
      view.destroy();
    },
  };
}
