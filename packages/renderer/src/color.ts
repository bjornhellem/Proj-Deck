import type { Theme } from "@deck/core-wasm";

/** RGBA in 0..1. */
export type RGBA = [number, number, number, number];

const cache = new Map<string, RGBA>();

/** Parses #rrggbb or #rrggbbaa. Returns magenta for anything invalid (makes bugs visible). */
export function parseHex(hex: string): RGBA {
  let c = cache.get(hex);
  if (c) return c;
  const m = /^#([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(hex);
  if (!m) c = [1, 0, 1, 1];
  else {
    const n = parseInt(m[1], 16);
    c = [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255, m[2] ? parseInt(m[2], 16) / 255 : 1];
  }
  cache.set(hex, c);
  return c;
}

/** Resolves a colour value (hex or `theme.name`) to RGBA. */
export function resolveColor(value: string, theme: Theme): RGBA {
  if (value.startsWith("theme.")) {
    const hex = theme.colors[value.slice(6)];
    return parseHex(hex ?? "#ff00ff");
  }
  return parseHex(value);
}

/** Resolves a font value (family or `theme.name`) to a family name. */
export function resolveFont(value: string | undefined, theme: Theme): string {
  const v = value ?? "theme.body";
  if (v.startsWith("theme.")) return theme.fonts[v.slice(6)] ?? theme.fonts.body;
  return v;
}
