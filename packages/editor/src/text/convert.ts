// Conversion between the deck's paragraphs/runs and ProseMirror documents.
import { Fragment, type Mark, type Node as PMNode } from "prosemirror-model";
import type { Paragraph, Run } from "@deck/core-wasm";
import { schema } from "./schema";

/** Run style: everything about a run except its text. */
export type RunStyle = Omit<Run, "text">;
/** Paragraph style: everything about a paragraph except its runs. */
export type ParaStyle = Omit<Paragraph, "runs">;

export const PARA_KEYS = ["align", "bullet", "level", "lineHeight", "spaceBefore", "spaceAfter"] as const;
const DEFAULTS: Record<string, unknown> = { align: "left", bullet: "none", level: 0, lineHeight: 1.2, spaceBefore: 0, spaceAfter: 0 };

export function marksFor(style: RunStyle): Mark[] {
  const m = schema.marks;
  const marks: Mark[] = [];
  if (style.font !== undefined) marks.push(m.font.create({ value: style.font }));
  if (style.size !== undefined) marks.push(m.size.create({ value: style.size }));
  if (style.weight !== undefined && style.weight !== 400) marks.push(m.weight.create({ value: style.weight }));
  if (style.color !== undefined) marks.push(m.color.create({ value: style.color }));
  if (style.italic) marks.push(m.italic.create());
  if (style.underline) marks.push(m.underline.create());
  return marks;
}

export function styleOf(marks: readonly Mark[]): RunStyle {
  const s: RunStyle = {};
  for (const mk of marks) {
    const name = mk.type.name;
    if (name === "font") s.font = mk.attrs.value;
    else if (name === "size") s.size = mk.attrs.value;
    else if (name === "weight") s.weight = mk.attrs.value;
    else if (name === "color") s.color = mk.attrs.value;
    else if (name === "italic") s.italic = true;
    else if (name === "underline") s.underline = true;
  }
  return s;
}

/** Deck paragraphs → ProseMirror doc. Empty runs are dropped (ProseMirror has no empty text). */
export function toDoc(paras: Paragraph[]): PMNode {
  const list = paras.length ? paras : [{ runs: [] }];
  return schema.node(
    "doc",
    null,
    list.map((p) => {
      const attrs: Record<string, unknown> = {};
      for (const k of PARA_KEYS) attrs[k] = p[k] ?? null;
      const texts = p.runs.filter((r) => r.text !== "").map((r) => schema.text(r.text, marksFor(r)));
      return schema.node("paragraph", attrs, Fragment.from(texts));
    }),
  );
}

const sameStyle = (a: RunStyle, b: RunStyle) => JSON.stringify(a) === JSON.stringify(b);

/** Paragraph attributes without defaults, in the deck's form. */
export function paraStyleOf(node: PMNode): ParaStyle {
  const p: Record<string, unknown> = {};
  for (const k of PARA_KEYS) {
    const v = node.attrs[k];
    if (v !== null && v !== undefined && v !== DEFAULTS[k]) p[k] = v;
  }
  return p as ParaStyle;
}

/**
 * ProseMirror doc → deck paragraphs. Adjacent text with the same marks becomes
 * one run; default paragraph values are omitted. An empty paragraph keeps an
 * empty run styled like the text before it (or after it), so a blank line in a
 * heading keeps the heading's height.
 */
export function fromDoc(doc: PMNode): Paragraph[] {
  const paras: Paragraph[] = [];
  doc.forEach((node) => {
    const p: Paragraph = { ...paraStyleOf(node), runs: [] };
    node.forEach((t) => {
      const style = styleOf(t.marks);
      const last = p.runs[p.runs.length - 1];
      if (last) {
        const { text: _, ...lastStyle } = last;
        if (sameStyle(lastStyle, style)) {
          last.text += t.text ?? "";
          return;
        }
      }
      p.runs.push({ text: t.text ?? "", ...style });
    });
    paras.push(p);
  });
  // Style empty paragraphs from their neighbours: the last run before, else the first run after.
  paras.forEach((p, i) => {
    if (p.runs.length) return;
    const before = paras.slice(0, i).reverse().find((q) => q.runs.length > 0);
    const after = paras.slice(i + 1).find((q) => q.runs.length > 0);
    const src = before ? before.runs[before.runs.length - 1] : after?.runs[0];
    const { text: _, ...style } = src ?? { text: "" };
    p.runs.push({ text: "", ...style });
  });
  return paras;
}
