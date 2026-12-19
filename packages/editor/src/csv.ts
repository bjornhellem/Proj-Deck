// CSV for tables: parsing (quotes, escaped quotes, line breaks in quotes), delimiter detection
// (comma; semicolon, which Excel uses where the comma is the decimal sign, as in Norway; tab),
// and refreshing tables from the CSV files they came from.
import type { Op, SlideObject } from "@deck/core-wasm";
import type { EditorStore } from "./store";

export const MAX_ROWS = 200;
export const MAX_COLS = 30;

export function detectDelimiter(text: string): string {
  const firstLines = text.split(/\r?\n/, 5).join("\n");
  const count = (d: string) => firstLines.split(d).length - 1;
  return ["\t", ";", ","].reduce((best, d) => (count(d) > count(best) ? d : best), ",");
}

/** Parses CSV text into rows of cells (trimmed to the table limits). */
export function parseCsv(input: string, delimiter = detectDelimiter(input)): string[][] {
  const text = input.replace(/^\uFEFF/, "");
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') (cell += '"'), i++;
        else quoted = false;
      } else cell += ch;
    } else if (ch === '"' && cell === "") quoted = true;
    else if (ch === delimiter) row.push(cell), (cell = "");
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
      if (rows.length >= MAX_ROWS) break;
    } else cell += ch;
  }
  if (cell !== "" || row.length) row.push(cell), rows.push(row);
  const trimmed = rows.filter((r) => r.some((c) => c.trim() !== "")).map((r) => r.slice(0, MAX_COLS).map((c) => c.trim().slice(0, 1000)));
  return trimmed.length ? trimmed : [[""]];
}

/** Rows as CSV text (comma-separated, quoted where needed), for editing cells as text. */
export function toCsv(rows: string[][], delimiter = ","): string {
  const q = (c: string) => (/["\n\r]/.test(c) || c.includes(delimiter) ? `"${c.replace(/"/g, '""')}"` : c);
  return rows.map((r) => r.map(q).join(delimiter)).join("\n");
}

/**
 * Brings every table whose `source` CSV is in the deck up to date with it (one undo step).
 * Used after opening a deck, so a report deck shows the latest numbers when its CSV was replaced.
 * Returns how many tables changed.
 */
export function refreshTables(store: EditorStore, only?: { slide: string; id: string }): number {
  const ops: Op[] = [];
  const decoder = new TextDecoder();
  for (const slide of store.doc.deck().slides) {
    const walk = (objs: SlideObject[]) => {
      for (const o of objs) {
        if (o.type === "group") walk(o.children);
        if (o.type !== "table" || !o.source) continue;
        if (only && (only.slide !== slide.id || only.id !== o.id)) continue;
        const bytes = store.assets.files.get(o.source);
        if (!bytes) continue;
        const rows = parseCsv(decoder.decode(bytes));
        if (JSON.stringify(rows) !== JSON.stringify(o.rows)) ops.push({ op: "updateObject", slide: slide.id, id: o.id, props: { rows } });
      }
    };
    walk(slide.objects);
  }
  if (ops.length) store.apply(ops);
  return ops.length;
}
