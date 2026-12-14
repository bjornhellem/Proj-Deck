// Paragraph layout rules shared by the CanvasKit renderer and the DOM text
// editor, so bullets and indents look the same in both.
import type { Paragraph } from "@deck/core-wasm";

/** One indent step, in multiples of the paragraph's base font size. */
export const INDENT_EM = 1.4;
export const DEFAULT_SIZE = 32;

/** The paragraph's base size: its first run's size (bullets and indents scale with it). */
export function baseSize(p: Paragraph): number {
  return p.runs[0]?.size ?? DEFAULT_SIZE;
}

/**
 * Horizontal layout of a paragraph, in slide units from the text box's left:
 * - plain paragraphs are indented by `level` steps;
 * - bulleted ones hang: the bullet sits at `level` steps and the text one step further.
 */
export function paragraphIndents(p: Paragraph): { textX: number; bulletX: number } {
  const step = INDENT_EM * baseSize(p);
  const level = p.level ?? 0;
  const bulleted = (p.bullet ?? "none") !== "none";
  return { bulletX: level * step, textX: (level + (bulleted ? 1 : 0)) * step };
}

const DISC = ["•", "◦", "▪"];

/**
 * Bullet label for each paragraph (null when it has none). Numbers count
 * consecutive numbered paragraphs at the same level; a paragraph at a lower
 * level, or an unnumbered one at the same level, restarts the count below it.
 */
export function bulletLabels(paras: Paragraph[]): (string | null)[] {
  const counters: number[] = [];
  return paras.map((p) => {
    const level = p.level ?? 0;
    counters.length = Math.min(counters.length, level + 1); // deeper counts end
    const bullet = p.bullet ?? "none";
    if (bullet === "number") {
      counters[level] = (counters[level] ?? 0) + 1;
      return `${counters[level]}.`;
    }
    counters[level] = 0;
    return bullet === "disc" ? DISC[level % DISC.length] : null;
  });
}
