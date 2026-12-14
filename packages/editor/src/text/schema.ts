// ProseMirror schema mirroring the deck's text model:
// doc → paragraph+ (align, bullet, level, lineHeight, spaceBefore, spaceAfter)
// text carries one mark per run property (font, size, weight, italic, underline, color).
// Mark-to-DOM styling needs the theme, which the edit session provides.
import { Schema, type Mark } from "prosemirror-model";
import type { Theme } from "@deck/core-wasm";
import { resolveFont } from "@deck/renderer";

/** Theme used to turn theme references into CSS while editing. */
let theme: Theme = { colors: { bg: "#000000", fg: "#ffffff" }, fonts: { body: "Inter" } };
export function setEditingTheme(t: Theme): void {
  theme = t;
}

export function cssColor(v: string): string {
  return v.startsWith("theme.") ? (theme.colors[v.slice(6)] ?? "#ff00ff") : v;
}

export function cssFont(v: string | undefined): string {
  return `"${resolveFont(v, theme)}", Inter, sans-serif`;
}

/** A mark carrying one value, rendered as an inline style and parsed back from it (for copy/paste). */
const valueMark = (prop: string, toStyle: (v: never) => string, parse: (css: string) => unknown) => ({
  attrs: { value: {} },
  toDOM: (m: Mark) => ["span", { style: toStyle(m.attrs.value as never) }, 0] as const,
  parseDOM: [{ style: prop, getAttrs: (css: string) => ({ value: parse(css) }) }],
});

export const schema = new Schema({
  nodes: {
    doc: { content: "paragraph+" },
    paragraph: {
      content: "text*",
      attrs: {
        align: { default: null },
        bullet: { default: null },
        level: { default: null },
        lineHeight: { default: null },
        spaceBefore: { default: null },
        spaceAfter: { default: null },
      },
      // Indent, bullet label and spacing are added as decorations (see session.ts),
      // because they depend on the paragraph's content (base size, numbering).
      toDOM: (n) => ["p", { style: `text-align:${n.attrs.align ?? "left"};line-height:${n.attrs.lineHeight ?? 1.2}` }, 0],
      parseDOM: [{ tag: "p" }],
    },
    text: {},
  },
  marks: {
    // data-* attributes keep the deck value (e.g. "theme.accent") through copy/paste.
    font: {
      attrs: { value: {} },
      toDOM: (m: Mark) => ["span", { style: `font-family:${cssFont(m.attrs.value)}`, "data-font": m.attrs.value }, 0] as const,
      parseDOM: [{ tag: "span[data-font]", getAttrs: (el: HTMLElement) => ({ value: el.dataset.font }) }],
    },
    size: valueMark("font-size", (v: number) => `font-size:${v}px`, (css) => parseFloat(css)),
    weight: valueMark("font-weight", (v: number) => `font-weight:${v};font-variation-settings:"wght" ${v}`, (css) => Number(css) || 700),
    color: {
      attrs: { value: {} },
      toDOM: (m: Mark) => ["span", { style: `color:${cssColor(m.attrs.value)}`, "data-color": m.attrs.value }, 0] as const,
      parseDOM: [{ tag: "span[data-color]", getAttrs: (el: HTMLElement) => ({ value: el.dataset.color }) }],
    },
    italic: { toDOM: () => ["em", 0], parseDOM: [{ tag: "em" }, { tag: "i" }] },
    underline: { toDOM: () => ["u", 0], parseDOM: [{ tag: "u" }] },
  },
});
