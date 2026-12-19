// Tree navigation: slides with a `parent` form a tree (cover → agenda → topics → details), and
// the presenter moves through it like rooms on a map. This file is the pure part: the tree,
// which slide each key leads to, where every slide sits on the map, and the camera path.
import type { Slide } from "@deck/core-wasm";

export interface SlideTree {
  /** Parent index per slide, or -1 for top level. Only an earlier slide counts as a parent. */
  parent: number[];
  children: number[][];
  /** Top-level slides, in deck order. */
  roots: number[];
  /** Where A goes: the slide marked `agenda`, else the shallowest slide with two or more children, else the first. */
  agenda: number;
  /** True when any slide has a parent, i.e. the deck uses tree navigation at all. */
  active: boolean;
  /** Top-left corner of each slide on the map, in slide units. */
  pos: { x: number; y: number }[];
  depth: number[];
}

/** Map spacing, as multiples of the slide size. */
export const GAP_X = 1.3;
export const GAP_Y = 1.55;

export function buildTree(slides: Slide[], size: { w: number; h: number }): SlideTree {
  const index = new Map(slides.map((s, i) => [s.id, i]));
  const parent = slides.map((s, i) => {
    const p = s.parent ? index.get(s.parent) : undefined;
    return p !== undefined && p < i ? p : -1;
  });
  const children = slides.map(() => [] as number[]);
  const roots: number[] = [];
  parent.forEach((p, i) => (p >= 0 ? children[p].push(i) : roots.push(i)));
  const depth = parent.map(() => 0);
  parent.forEach((p, i) => (depth[i] = p >= 0 ? depth[p] + 1 : 0));

  const marked = slides.findIndex((s) => s.agenda);
  let agenda = marked;
  if (agenda < 0) {
    const hubs = slides.map((_, i) => i).filter((i) => children[i].length >= 2);
    agenda = hubs.length ? hubs.reduce((a, b) => (depth[b] < depth[a] ? b : a)) : 0;
  }

  // Tidy layout: leaves take consecutive columns, a parent is centred over its children.
  const col = slides.map(() => 0);
  let next = 0;
  const place = (i: number): void => {
    if (!children[i].length) {
      col[i] = next++;
      return;
    }
    children[i].forEach(place);
    const kids = children[i];
    col[i] = (col[kids[0]] + col[kids[kids.length - 1]]) / 2;
  };
  roots.forEach(place);
  const pos = slides.map((_, i) => ({ x: col[i] * size.w * GAP_X, y: depth[i] * size.h * GAP_Y }));

  return { parent, children, roots, agenda, active: parent.some((p) => p >= 0), pos, depth };
}

export type Move = "down" | "up" | "left" | "right" | "agenda" | "home";

/** The slide a move leads to, or null if there's nowhere to go. */
export function target(tree: SlideTree, from: number, move: Move): number | null {
  const siblings = tree.parent[from] >= 0 ? tree.children[tree.parent[from]] : tree.roots;
  const at = siblings.indexOf(from);
  const pick = (i: number | undefined) => (i === undefined || i === from ? null : i);
  switch (move) {
    case "down":
      return pick(tree.children[from][0]);
    case "up":
      return pick(tree.parent[from] >= 0 ? tree.parent[from] : undefined);
    case "left":
      return pick(siblings[at - 1]);
    case "right":
      return pick(siblings[at + 1]);
    case "agenda":
      return pick(tree.agenda);
    case "home":
      return pick(tree.roots[0]);
  }
}

/** Where each arrow key leads from a slide when presenting (null: nowhere). */
export interface Exits {
  up: number | null;
  down: number | null;
  left: number | null;
  right: number | null;
  /** Left/Right have no sibling that way and carry on in deck order instead. */
  leftInOrder: boolean;
  rightInOrder: boolean;
}

/**
 * The presenter's arrow keys from slide `from`: the tree moves, with Left/Right carrying on in
 * deck order past the first / last sibling, so no key is a dead end. The presenter, its
 * navigation overlay, the speaker view and the editor all read this, so they always agree.
 */
export function exits(tree: SlideTree, from: number): Exits {
  const count = tree.parent.length;
  const left = target(tree, from, "left");
  const right = target(tree, from, "right");
  return {
    up: target(tree, from, "up"),
    down: target(tree, from, "down"),
    left: left ?? (from > 0 ? from - 1 : null),
    right: right ?? (from < count - 1 ? from + 1 : null),
    leftInOrder: left === null && from > 0,
    rightInOrder: right === null && from < count - 1,
  };
}

/**
 * A short name for a slide: the words of its biggest text (the title, not a small label or
 * breadcrumb above it; the first one wins a tie), preferring words over bare numbers, or
 * "Slide n". Text inside groups counts too.
 */
export function slideTitle(slides: Slide[], i: number, max = 32): string {
  let best: { size: number; words: string } | null = null;
  const visit = (objects: Slide["objects"]) => {
    for (const o of objects) {
      if (o.type === "group") visit(o.children);
      if (o.type !== "text" || o.hidden) continue;
      const words = o.text.flatMap((p) => p.runs.map((r) => r.text)).join(" ").replace(/\s+/g, " ").trim();
      const size = Math.max(0, ...o.text.flatMap((p) => p.runs.map((r) => r.size ?? 32)));
      // Words beat bare numbers ("01" on a section slide is decoration, its title is the name).
      const rank = size + (/\p{L}/u.test(words) ? 10000 : 0);
      if (words && (!best || rank > best.size)) best = { size: rank, words };
    }
  };
  visit(slides[i]?.objects ?? []);
  const words = (best as { words: string } | null)?.words ?? "";
  if (!words) return `Slide ${i + 1}`;
  return words.length > max ? `${words.slice(0, max - 1).trimEnd()}…` : words;
}

/**
 * A smooth zoom-and-pan between two views (van Wijk & Nuij, "Smooth and efficient zooming and
 * panning", 2003): the camera pulls back as it travels and settles in, which reads as moving
 * through one space rather than sliding pictures. Views are a centre and a visible width.
 */
export interface CameraPath {
  /** Length of the path in the paper's units; travel time is based on it. */
  length: number;
  /** Camera at s in 0..1 of the path. */
  at(s: number): { x: number; y: number; w: number };
}

const RHO = 1.42;

export function cameraPath(a: { x: number; y: number; w: number }, b: { x: number; y: number; w: number }): CameraPath {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const d = Math.hypot(dx, dy);
  const w0 = a.w;
  const w1 = b.w;
  if (d < 1e-6) {
    const k = w1 < w0 ? -1 : 1;
    const S = Math.abs(Math.log(w1 / w0)) / RHO;
    return { length: S, at: (s) => ({ x: a.x, y: a.y, w: S ? w0 * Math.exp(k * RHO * s * S) : w0 }) };
  }
  const r2 = RHO * RHO;
  const b0 = (w1 * w1 - w0 * w0 + r2 * r2 * d * d) / (2 * w0 * r2 * d);
  const b1 = (w1 * w1 - w0 * w0 - r2 * r2 * d * d) / (2 * w1 * r2 * d);
  const r0 = Math.log(-b0 + Math.sqrt(b0 * b0 + 1));
  const r1 = Math.log(-b1 + Math.sqrt(b1 * b1 + 1));
  const S = (r1 - r0) / RHO;
  return {
    length: S,
    at(s) {
      if (s <= 0) return { x: a.x, y: a.y, w: w0 };
      const t = s * S;
      const u = (w0 / r2) * Math.cosh(r0) * Math.tanh(RHO * t + r0) - (w0 / r2) * Math.sinh(r0);
      const f = s >= 1 ? 1 : u / d;
      return { x: a.x + dx * f, y: a.y + dy * f, w: s >= 1 ? w1 : (w0 * Math.cosh(r0)) / Math.cosh(RHO * t + r0) };
    },
  };
}

/** Travel time in seconds for a path: short hops are quick, long journeys take a little longer. */
export function travelTime(path: CameraPath): number {
  return Math.min(1.9, Math.max(0.75, 0.5 + 0.38 * path.length));
}

/** Gentle start and stop for moving along the path (the path itself already eases the zoom). */
export function travelEase(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}
