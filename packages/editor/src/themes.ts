// Ready-made themes and starting layouts.
//
// Dark themes use deep colours rather than black; light themes are bright, high-contrast
// white-ish slides. Every preset defines the same colour names (bg, fg, accent, muted, sun) and
// fonts (heading, body), so switching presets never breaks a deck that uses them.
import type { Deck, Slide, SlideObject, Theme } from "@deck/core-wasm";

export interface ThemePreset {
  name: string;
  dark: boolean;
  theme: Theme;
}

const fonts = { heading: "Space Grotesk", body: "Inter" };
const preset = (name: string, dark: boolean, bg: string, fg: string, accent: string, muted: string, sun: string): ThemePreset => ({ name, dark, theme: { colors: { bg, fg, accent, muted, sun }, fonts } });

export const THEME_PRESETS: ThemePreset[] = [
  preset("Midnight blue", true, "#0f1b3d", "#e8eeff", "#4f8cff", "#7384b4", "#ffc857"),
  preset("Deep purple", true, "#1e1235", "#f1e9ff", "#b06bff", "#8d77ad", "#ffb347"),
  preset("Ocean", true, "#06222e", "#dff1f7", "#ff2e7e", "#5b8c9b", "#ffc23d"),
  preset("Forest", true, "#0f2a22", "#e6f5ee", "#3ddc97", "#6f9582", "#f5d061"),
  preset("Ember", true, "#2a1410", "#fbeee8", "#ff6b3d", "#a8745f", "#ffd166"),
  preset("Bright", false, "#ffffff", "#111827", "#2563eb", "#6b7280", "#f59e0b"),
  preset("Paper", false, "#f7f3ea", "#2b2620", "#c2410c", "#8c8173", "#0f766e"),
  preset("Mint", false, "#effaf5", "#10261d", "#059669", "#5f7d70", "#e11d48"),
  preset("Sky", false, "#f2f7ff", "#0b1b33", "#7c3aed", "#64748b", "#0ea5e9"),
];

/**
 * Applies a preset but keeps any extra colours and fonts the current theme has (a deck may
 * reference them), so the change is always accepted.
 */
export function withPreset(current: Theme, p: ThemePreset): Theme {
  return { colors: { ...current.colors, ...p.theme.colors }, fonts: { ...current.fonts, ...p.theme.fonts } };
}

export type Layout = "blank" | "classic" | "topics";

export const LAYOUTS: { id: Layout; name: string; hint: string }[] = [
  { id: "blank", name: "Blank", hint: "One empty slide" },
  { id: "classic", name: "Classic", hint: "Title, agenda, three content slides, thank you" },
  { id: "topics", name: "Topics map", hint: "Cover, agenda and topics you can dive into or skip (tree navigation)" },
];

const text = (id: string, x: number, y: number, w: number, h: number, t: string, size: number, opts: { heading?: boolean; color?: string } = {}): SlideObject => ({
  id,
  type: "text",
  x,
  y,
  w,
  h,
  text: [{ runs: [{ text: t, size, ...(opts.heading ? { weight: 600, font: "theme.heading" } : {}), ...(opts.color ? { color: opts.color } : {}) }] }],
});
const bullets = (id: string, y: number, lines: string[]): SlideObject => ({
  id,
  type: "text",
  x: 140,
  y,
  w: 1320,
  h: lines.length * 64 + 40,
  text: lines.map((l) => ({ bullet: "disc" as const, runs: [{ text: l, size: 40 }] })),
});
const bar = (color = "theme.accent"): SlideObject => ({ id: "bar", type: "rect", x: 140, y: 230, w: 180, h: 14, radius: 7, fill: color });

/** A new deck: a layout in a theme. Returns deck.json text. */
export function newDeck(layout: Layout, theme: Theme): string {
  let slides: Slide[];
  if (layout === "blank") slides = [{ id: "s1", objects: [] }];
  else if (layout === "classic")
    slides = [
      { id: "title", ambient: { type: "drift" }, objects: [bar(), text("title", 140, 300, 1320, 180, "Presentation title", 110, { heading: true }), text("sub", 140, 500, 1320, 80, "Subtitle · Name · Date", 40, { color: "theme.muted" })] },
      { id: "agenda", transition: { type: "fade" }, objects: [bar("theme.sun"), text("title", 140, 120, 1320, 130, "Agenda", 84, { heading: true }), bullets("items", 300, ["First topic", "Second topic", "Third topic"])] },
      ...[1, 2, 3].map((n): Slide => ({ id: `content-${n}`, transition: { type: "fade" }, objects: [bar(), text("title", 140, 120, 1320, 130, `Topic ${n}`, 72, { heading: true }), bullets("points", 300, ["A key point", "Another point", "A third point"])] })),
      { id: "end", transition: { type: "fade" }, ambient: { type: "drift" }, objects: [text("title", 140, 360, 1320, 180, "Thank you", 120, { heading: true })] },
    ];
  else {
    const topics = ["First topic", "Second topic", "Third topic"];
    slides = [
      { id: "cover", ambient: { type: "drift" }, objects: [bar(), text("title", 140, 300, 1320, 180, "Presentation title", 110, { heading: true }), text("sub", 140, 500, 1320, 80, "↓ to begin · A for the agenda", 36, { color: "theme.muted" })] },
      { id: "agenda", parent: "cover", agenda: true, objects: [bar("theme.sun"), text("title", 140, 120, 1320, 130, "Agenda", 84, { heading: true }), bullets("items", 300, topics.map((t, i) => `${i + 1}  ${t}`))] },
      ...topics.flatMap((t, i): Slide[] => [
        { id: `topic-${i + 1}`, parent: "agenda", objects: [bar(), text("title", 140, 320, 1320, 160, t, 100, { heading: true }), text("hint", 140, 500, 1320, 70, "↓ for detail · ↑ back to the agenda", 36, { color: "theme.muted" })] },
        { id: `topic-${i + 1}-detail`, parent: `topic-${i + 1}`, objects: [bar(), text("title", 140, 120, 1320, 130, `${t}: detail`, 72, { heading: true }), bullets("points", 300, ["A key point", "Another point"])] },
      ]),
      { id: "end", ambient: { type: "drift" }, objects: [text("title", 140, 360, 1320, 180, "Thank you", 120, { heading: true })] },
    ];
  }
  const deck: Deck = { format: "deck/0.1", size: { w: 1600, h: 900 }, theme, slides: slides as Deck["slides"] };
  return JSON.stringify(deck, null, 2);
}
