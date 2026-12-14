// In-place rich text editing: a ProseMirror view laid exactly over a text
// object while it's being edited (the canvas skips drawing that object).
//
// - Positioned with the same transform as the canvas: view (scale, offset),
//   then the object's centre-rotate. Inside, CSS px are slide units, so font
//   sizes, indents and line heights match the CanvasKit layout.
// - Every change is applied to the document as a `setText` op inside one
//   transaction (begin on enter, commit on exit): the canvas, thumbnails and
//   other views stay live, and the whole session is one undo step.
// - Bullets and indents come from the renderer's shared layout rules, applied
//   as node decorations.
import { baseKeymap, splitBlock } from "prosemirror-commands";
import { history, redo, undo } from "prosemirror-history";
import { keymap } from "prosemirror-keymap";
import { EditorState, Plugin, TextSelection, type Command } from "prosemirror-state";
import { Decoration, DecorationSet, EditorView } from "prosemirror-view";
import type { Node as PMNode } from "prosemirror-model";
import type { SlideObject } from "@deck/core-wasm";
import { bulletLabels, paragraphIndents, baseSize } from "@deck/renderer";
import type { EditorStore, View } from "../store";
import { fromDoc, paraStyleOf, styleOf, toDoc, type ParaStyle, type RunStyle } from "./convert";
import { cssColor, cssFont, schema, setEditingTheme } from "./schema";

type TextObject = Extract<SlideObject, { type: "text" }>;

/** Bullet labels, indents, spacing and base size for each paragraph, as decorations. */
function layoutDecorations(doc: PMNode): DecorationSet {
  const paras = fromDoc(doc);
  const labels = bulletLabels(paras);
  const decos: Decoration[] = [];
  let i = 0;
  doc.forEach((node, pos) => {
    const p = paras[i];
    const { textX, bulletX } = paragraphIndents(p);
    const first = p.runs[0] ?? { text: "" };
    const style = [
      `padding-left:${textX}px`,
      `margin:${p.spaceBefore ?? 0}px 0 ${p.spaceAfter ?? 0}px`,
      `font-size:${baseSize(p)}px`,
      `--bullet-x:${bulletX}px`,
      `--bullet-color:${cssColor(first.color ?? "theme.fg")}`,
      `--bullet-font:${cssFont(first.font)}`,
    ].join(";");
    const attrs: Record<string, string> = { style };
    if (labels[i]) {
      attrs["data-label"] = labels[i]!;
      attrs.class = "has-bullet";
    }
    decos.push(Decoration.node(pos, pos + node.nodeSize, attrs));
    i++;
  });
  return DecorationSet.create(doc, decos);
}

const layoutPlugin = new Plugin({
  state: {
    init: (_, s) => layoutDecorations(s.doc),
    apply: (tr, old) => (tr.docChanged ? layoutDecorations(tr.doc) : old),
  },
  props: {
    decorations(state) {
      return this.getState(state);
    },
  },
});

export class TextEditSession {
  readonly root: HTMLDivElement;
  readonly view: EditorView;
  readonly slideId: string;
  private ended = false;

  constructor(
    private store: EditorStore,
    host: HTMLElement,
    readonly id: string,
    opts: { selectAll?: boolean } = {},
  ) {
    const o = this.object!;
    this.slideId = store.slideId;
    const deck = store.doc.deck();
    setEditingTheme(deck.theme);

    this.root = document.createElement("div");
    this.root.className = "text-edit";
    this.root.dataset.testid = "text-editor";
    host.appendChild(this.root);

    store.begin();
    const state = EditorState.create({
      doc: toDoc(o.text),
      plugins: [history(), keymap(this.keys()), keymap(baseKeymap), layoutPlugin],
    });
    this.view = new EditorView(this.root, {
      state,
      dispatchTransaction: (tr) => {
        if (this.ended) return;
        this.view.updateState(this.view.state.apply(tr));
        if (tr.docChanged) this.sync();
        store.emit(); // the inspector shows the style at the cursor
      },
    });
    const doc = this.view.state.doc;
    // Text selections must start and end inside paragraphs (1 … size-1), not at the doc's edges.
    const sel = opts.selectAll ? TextSelection.between(doc.resolve(1), doc.resolve(doc.content.size - 1)) : TextSelection.atEnd(doc);
    this.view.dispatch(this.view.state.tr.setSelection(sel));
    this.position(store.view);
    this.view.focus();
  }

  get object(): TextObject | undefined {
    const o = this.store.doc.slide(this.slideId ?? this.store.slideId)?.objects.find((x) => x.id === this.id);
    return o?.type === "text" ? o : undefined;
  }

  /** Places the editor over the object, matching the canvas transform. */
  position(v: View): void {
    const o = this.object;
    if (!o) return;
    const s = this.root.style;
    s.width = `${o.w}px`;
    s.minHeight = `${o.h}px`;
    s.transform = `translate(${v.ox}px, ${v.oy}px) scale(${v.scale}) translate(${o.x + o.w / 2}px, ${o.y + o.h / 2}px) rotate(${o.rotation ?? 0}deg) translate(${-o.w / 2}px, ${-o.h / 2}px)`;
    s.justifyContent = { top: "flex-start", middle: "center", bottom: "flex-end" }[o.verticalAlign ?? "top"];
    s.opacity = String(o.opacity ?? 1);
    const theme = this.store.doc.deck().theme;
    s.color = cssColor("theme.fg");
    s.fontFamily = cssFont(theme.fonts.body ? "theme.body" : undefined);
  }

  /** Writes the editor's content to the document (inside the session's transaction). */
  private sync() {
    const o = this.object;
    if (!o) return this.end();
    const text = fromDoc(this.view.state.doc);
    const ops: Parameters<EditorStore["apply"]>[0] = [{ op: "setText", slide: this.slideId, id: this.id, text }];
    // Grow the box to fit the text (never shrink while typing).
    const h = Math.ceil((this.view.dom as HTMLElement).offsetHeight);
    if (h > o.h) ops.push({ op: "resizeObject", slide: this.slideId, id: this.id, w: o.w, h });
    this.store.apply(ops, { emit: false });
  }

  /** Style at the cursor (or the start of the selection). */
  runStyle(): RunStyle {
    const { state } = this.view;
    const { empty, $from, from, to } = state.selection;
    if (empty) return styleOf(state.storedMarks ?? $from.marks());
    let found: RunStyle | null = null;
    state.doc.nodesBetween(from, to, (n) => {
      if (!found && n.isText) found = styleOf(n.marks);
      return !found;
    });
    return found ?? styleOf($from.marks());
  }

  /** Style of the paragraph where the selection starts. */
  paraStyle(): ParaStyle {
    const { doc, selection } = this.view.state;
    const pos = Math.min(Math.max(selection.from, 1), doc.content.size - 1);
    return paraStyleOf(doc.resolve(pos).parent);
  }

  /** Sets run properties on the selection (or for the next typed text). `null`/`false` removes. */
  setRun(patch: Partial<Record<keyof RunStyle, unknown>>): void {
    const { state } = this.view;
    const { empty, from, to } = state.selection;
    const tr = state.tr;
    for (const [k, v] of Object.entries(patch)) {
      const type = schema.marks[k];
      const remove = v === null || v === undefined || v === false || (k === "weight" && v === 400);
      const mark = remove ? null : type.spec.attrs ? type.create({ value: v }) : type.create();
      if (empty) {
        tr.removeStoredMark(type);
        if (mark) tr.addStoredMark(mark);
      } else {
        tr.removeMark(from, to, type);
        if (mark) tr.addMark(from, to, mark);
      }
    }
    this.view.dispatch(tr);
    this.view.focus();
  }

  /** Sets paragraph properties on every paragraph the selection touches. */
  setPara(patch: Partial<Record<keyof ParaStyle, unknown>> | ((p: ParaStyle) => Partial<Record<keyof ParaStyle, unknown>>)): void {
    const { state } = this.view;
    const { from, to } = state.selection;
    const tr = state.tr;
    state.doc.nodesBetween(from, to, (n, pos) => {
      if (n.type !== schema.nodes.paragraph) return true;
      const current = paraStyleOf(n);
      const p = typeof patch === "function" ? patch(current) : patch;
      tr.setNodeMarkup(pos, null, { ...n.attrs, ...p });
      return false;
    });
    // Keep any style chosen for the next typed text (steps would otherwise clear it).
    if (state.storedMarks) tr.setStoredMarks(state.storedMarks);
    this.view.dispatch(tr);
    this.view.focus();
  }

  private keys(): Record<string, Command> {
    const run = (fn: () => void): Command => () => (fn(), true);
    const level = (d: number) => run(() => this.setPara((p) => ({ level: Math.max(0, Math.min(8, (p.level ?? 0) + d)) || null })));
    const toggleBullet = (b: "disc" | "number") => run(() => this.setPara((p) => ({ bullet: p.bullet === b ? null : b })));
    // Enter keeps the paragraph's style (bullets continue); on an empty bullet it ends the list.
    const enter: Command = (state, dispatch) => {
      const para = state.selection.$from.parent;
      if (para.content.size === 0 && para.attrs.bullet && para.attrs.bullet !== "none") {
        const pos = state.selection.$from.before();
        const lvl = para.attrs.level ?? 0;
        dispatch?.(state.tr.setNodeMarkup(pos, null, { ...para.attrs, ...(lvl > 0 ? { level: lvl - 1 || null } : { bullet: null }) }));
        return true;
      }
      const marks = state.storedMarks ?? state.selection.$from.marks();
      return splitBlock(state, (tr) => {
        tr.setNodeMarkup(tr.selection.$from.before(), null, { ...para.attrs });
        tr.ensureMarks(marks);
        dispatch?.(tr);
      });
    };
    return {
      "Mod-z": undo,
      "Mod-y": redo,
      "Shift-Mod-z": redo,
      "Mod-b": run(() => this.setRun({ weight: (this.runStyle().weight ?? 400) >= 600 ? null : 700 })),
      "Mod-i": run(() => this.setRun({ italic: !this.runStyle().italic })),
      "Mod-u": run(() => this.setRun({ underline: !this.runStyle().underline })),
      "Shift-Mod-8": toggleBullet("disc"),
      "Shift-Mod-7": toggleBullet("number"),
      Tab: level(1),
      "Shift-Tab": level(-1),
      Enter: enter,
      Escape: run(() => this.store.endTextEdit()),
      "Mod-Enter": run(() => this.store.endTextEdit()),
    };
  }

  /** Commits the session as one undo step and removes the editor. */
  end(): void {
    if (this.ended) return;
    this.ended = true;
    this.store.commit();
    this.view.destroy();
    this.root.remove();
  }
}
