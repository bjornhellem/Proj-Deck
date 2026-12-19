import type { Deck, SlideObject } from "@deck/core-wasm";
import demo from "../../../schema/examples/demo.deck.json?raw";
import tree from "../../../schema/examples/tree.deck.json?raw";

export const demoDeck = demo;
/** A deck that uses tree navigation (`?sample=tree`). */
export const treeDeck = tree;

/** URLs of the demo's asset files, by deck path ("assets/aurora.jpg"). */
export const demoAssetUrls: Record<string, string> = Object.fromEntries(
  Object.entries(import.meta.glob("../../../schema/examples/assets/*", { query: "?url", import: "default", eager: true }) as Record<string, string>).map(
    ([k, v]) => [k.replace(/^.*\/schema\/examples\//, ""), v],
  ),
);

/** A one-slide deck with `n` mixed shapes, for performance testing (`?stress=200`). */
export function stressDeck(n: number): string {
  const objects: SlideObject[] = [];
  const colors = ["theme.accent", "theme.fg", "#3b6b7a", "#ffc23d", "#7c5cff"];
  const cols = Math.ceil(Math.sqrt((n * 16) / 9));
  for (let i = 0; i < n; i++) {
    const col = i % cols;
    const row = Math.floor(i / cols);
    const base = { id: `o${i}`, x: 20 + col * (1560 / cols), y: 20 + row * (860 / Math.ceil(n / cols)), w: 50, h: 40, rotation: (i * 7) % 45 };
    const fill = colors[i % colors.length];
    const kind = i % 4;
    objects.push(
      kind === 0
        ? { ...base, type: "rect", radius: 8, fill }
        : kind === 1
          ? { ...base, type: "ellipse", fill, stroke: "theme.fg", strokeWidth: 2 }
          : kind === 2
            ? { ...base, type: "path", d: "M50 0 L100 100 L0 100 Z", fill }
            : { ...base, type: "text", w: 80, text: [{ runs: [{ text: `T${i}`, size: 20 }] }] },
    );
  }
  const deck: Deck = {
    format: "deck/0.1",
    size: { w: 1600, h: 900 },
    theme: { colors: { bg: "#06222e", fg: "#dff1f7", accent: "#ff2e7e" }, fonts: { heading: "Space Grotesk", body: "Inter" } },
    slides: [{ id: "s1", objects }],
  };
  return JSON.stringify(deck);
}
