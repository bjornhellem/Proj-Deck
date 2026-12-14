// One formatting interface for the inspector: the open editing session (acts on
// the selection) or a selected text object (acts on all of its text).
import type { Op, Paragraph } from "@deck/core-wasm";
import type { EditorStore } from "../store";
import type { ParaStyle, RunStyle } from "./convert";

export type Patch<T> = Partial<Record<keyof T, unknown>>;

export interface TextFormat {
  /** True while editing in place (changes apply to the selection). */
  editing: boolean;
  run: RunStyle;
  para: ParaStyle;
  setRun(patch: Patch<RunStyle>): void;
  setPara(patch: Patch<ParaStyle> | ((p: ParaStyle) => Patch<ParaStyle>)): void;
}

/** Applies a patch to an object: null/false/undefined (and weight 400) remove the key. */
function merge<T extends object>(obj: T, patch: Patch<T>): T {
  const out = { ...obj } as Record<string, unknown>;
  for (const [k, v] of Object.entries(patch)) {
    if (v === null || v === undefined || v === false || (k === "weight" && v === 400) || (k === "level" && v === 0)) delete out[k];
    else out[k] = v;
  }
  return out as T;
}

export function textFormat(store: EditorStore, id: string): TextFormat | null {
  const s = store.textSession;
  if (s && s.id === id) {
    return { editing: true, run: s.runStyle(), para: s.paraStyle(), setRun: (p) => s.setRun(p), setPara: (p) => s.setPara(p) };
  }
  const o = store.object(id);
  if (!o || o.type !== "text") return null;
  const first = o.text[0] ?? { runs: [] };
  const { text: _, ...run } = first.runs[0] ?? { text: "" };
  const { runs: __, ...para } = first;
  const set = (text: Paragraph[]) => store.apply({ op: "setText", slide: store.slideId, id, text } as Op);
  return {
    editing: false,
    run,
    para,
    setRun: (patch) => set(o.text.map((p) => ({ ...p, runs: p.runs.map((r) => merge(r, patch)) }))),
    setPara: (patch) =>
      set(
        o.text.map((p) => {
          const { runs, ...ps } = p;
          return { ...merge(ps, typeof patch === "function" ? patch(ps) : patch), runs };
        }),
      ),
  };
}
