// User-level commands. Each one turns into a batch of ops (one undo step).
import type { Op, SlideObject } from "@deck/core-wasm";
import { buildTree } from "@deck/player";
import type { EditorStore } from "./store";

export type ShapeKind = "rect" | "ellipse" | "star" | "text" | "line" | "arrow" | "table";

const STAR = "M50 0 L61 35 L98 35 L68 57 L79 91 L50 70 L21 91 L32 57 L2 35 L39 35 Z";
// Lines and arrows are open paths across the middle of their 0–100 box. Rotate
// them to point anywhere; the box height is only the grab area.
const LINE = "M0 50 L100 50";
const ARROW = "M0 50 L100 50 M86 15 L100 50 L86 85";

export function addShape(store: EditorStore, kind: ShapeKind): void {
  const { w: sw, h: sh } = store.doc.deck().size;
  const id = store.freshId(kind);
  const [w, h] = kind === "text" ? [600, 120] : kind === "line" || kind === "arrow" ? [400, 40] : kind === "table" ? [1000, 400] : [300, 300];
  const common = { id, x: Math.round((sw - w) / 2), y: Math.round((sh - h) / 2), w, h };
  const object: SlideObject =
    kind === "rect"
      ? { ...common, type: "rect", radius: 24, fill: "theme.accent" }
      : kind === "ellipse"
        ? { ...common, type: "ellipse", fill: "theme.accent" }
        : kind === "star"
          ? { ...common, type: "path", d: STAR, fill: "theme.accent" }
          : kind === "table"
            ? { ...common, type: "table", rows: [["Item", "Q1", "Q2"], ["Alpha", "120", "140"], ["Beta", "90", "115"], ["Total", "210", "255"]], radius: 12 }
            : kind === "line" || kind === "arrow"
            ? { ...common, type: "path", d: kind === "line" ? LINE : ARROW, stroke: "theme.fg", strokeWidth: 6 }
            : { ...common, type: "text", text: [{ runs: [{ text: "Text", size: 64 }] }] };
  if (store.apply({ op: "addObject", slide: store.slideId, object })) {
    store.select([id]);
    // New text boxes open for typing, with the placeholder selected.
    if (kind === "text") store.startTextEdit(id, { selectAll: true });
  }
}

export function deleteSelection(store: EditorStore): void {
  const ids = store.selection;
  if (!ids.length) return;
  if (store.apply(ids.map((id) => ({ op: "deleteObject", slide: store.slideId, id }) as Op))) store.select([]);
}

/** Adds copies of `objs` to the current slide, offset by `offset`. Ids are renumbered unless `keepIds`. */
function insertCopies(store: EditorStore, objs: SlideObject[], offset: number, keepIds = false): void {
  if (!objs.length) return;
  const ops: Op[] = [];
  const newIds: string[] = [];
  const taken = new Set<string>();
  const fresh = (base: string) => {
    const id = store.freshId(base, taken);
    taken.add(id);
    return id;
  };
  const renumber = (o: SlideObject): SlideObject => {
    const copy = { ...o, id: fresh(o.id.replace(/-\d+$/, "")) } as SlideObject;
    if (copy.type === "group") copy.children = copy.children.map(renumber) as typeof copy.children;
    return copy;
  };
  for (const o of objs) {
    const c = keepIds ? (structuredClone(o) as SlideObject) : renumber(o);
    c.x += offset;
    c.y += offset;
    newIds.push(c.id);
    ops.push({ op: "addObject", slide: store.slideId, object: c });
  }
  if (store.apply(ops)) store.select(newIds);
}

/** Copies the selection with fresh ids, offset a little. */
export function duplicateSelection(store: EditorStore): void {
  insertCopies(store, store.selectedObjects, 20);
}

// ----- clipboard

/** Marks deck objects on the system clipboard so another editor tab can paste them. */
export const CLIP_PREFIX = "proj-deck/objects:";

interface Clip {
  objects: SlideObject[];
  /** Slide they were copied from, and how many times they've been pasted on each slide. */
  from: string;
  pastes: Map<string, number>;
}
let clip: Clip | null = null;

/** Remembers the selection and returns it as clipboard text (or null if nothing is selected). */
export function copySelection(store: EditorStore): string | null {
  const objects = store.selectedObjects;
  if (!objects.length) return null;
  clip = { objects: structuredClone(objects), from: store.slideId, pastes: new Map() };
  return CLIP_PREFIX + JSON.stringify(objects);
}

export function cutSelection(store: EditorStore): string | null {
  const text = copySelection(store);
  if (text) {
    deleteSelection(store);
    // A cut pastes back in place.
    clip!.pastes.set(clip!.from, -1);
  }
  return text;
}

/**
 * Pastes clipboard text: deck objects copied here or in another tab, or plain text as a text box.
 * Returns false if there was nothing usable.
 *
 * On the slide they came from, each paste steps down and right. On another slide the first paste
 * lands in the same place and keeps the original ids where they're free there, so the objects
 * morph between the two slides.
 */
export function paste(store: EditorStore, text: string | null): boolean {
  if (text?.startsWith(CLIP_PREFIX)) {
    let objects: SlideObject[];
    try {
      objects = JSON.parse(text.slice(CLIP_PREFIX.length));
    } catch {
      return false;
    }
    // From another tab: start a fresh clip so offsets count from here.
    if (!clip || JSON.stringify(clip.objects) !== JSON.stringify(objects)) clip = { objects, from: "", pastes: new Map() };
  } else if (text && text.trim()) {
    return pasteText(store, text), true;
  }
  if (!clip) return false;
  const here = store.slideId;
  const n = (clip.pastes.get(here) ?? (here === clip.from ? 0 : -1)) + 1;
  clip.pastes.set(here, n);
  const used = new Set<string>();
  const walk = (objs: SlideObject[]) => objs.forEach((o) => (used.add(o.id), o.type === "group" && walk(o.children)));
  walk(store.slide.objects);
  const ids = (o: SlideObject): string[] => [o.id, ...(o.type === "group" ? o.children.flatMap(ids) : [])];
  const keepIds = n === 0 && !clip.objects.flatMap(ids).some((id) => used.has(id));
  insertCopies(store, clip.objects, n * 20, keepIds);
  return true;
}

/** Plain text from elsewhere becomes a text box, one paragraph per line. */
function pasteText(store: EditorStore, text: string): void {
  const { w: sw, h: sh } = store.doc.deck().size;
  const lines = text.replace(/\r\n?/g, "\n").split("\n").slice(0, 200);
  const id = store.freshId("text");
  const w = 800;
  const h = Math.min(sh - 40, 60 * lines.length + 40);
  const object: SlideObject = {
    id,
    type: "text",
    x: Math.round((sw - w) / 2),
    y: Math.round((sh - h) / 2),
    w,
    h,
    text: lines.map((l) => ({ runs: [{ text: l, size: 40 }] })),
  };
  if (store.apply({ op: "addObject", slide: store.slideId, object })) store.select([id]);
}

// ----- align and distribute

export type Align = "left" | "center" | "right" | "top" | "middle" | "bottom";

/**
 * Lines up the selection's boxes along one edge or centre line of the selection's bounds.
 * A single object is aligned to the slide instead. Locked objects stay put.
 */
export function align(store: EditorStore, how: Align): void {
  const all = store.selectedObjects;
  const objs = all.filter((o) => !o.locked);
  if (!objs.length) return;
  const size = store.doc.deck().size;
  const ref = all.length === 1 ? { x: 0, y: 0, r: size.w, b: size.h } : bounds(all);
  const ops: Op[] = [];
  for (const o of objs) {
    let { x, y } = o;
    if (how === "left") x = ref.x;
    if (how === "center") x = (ref.x + ref.r - o.w) / 2;
    if (how === "right") x = ref.r - o.w;
    if (how === "top") y = ref.y;
    if (how === "middle") y = (ref.y + ref.b - o.h) / 2;
    if (how === "bottom") y = ref.b - o.h;
    x = Math.round(x * 100) / 100;
    y = Math.round(y * 100) / 100;
    if (x !== o.x || y !== o.y) ops.push({ op: "moveObject", slide: store.slideId, id: o.id, x, y });
  }
  if (ops.length) store.apply(ops);
}

/** Spaces three or more objects so the gaps between them are equal, keeping the outermost two in place. */
export function distribute(store: EditorStore, axis: "h" | "v"): void {
  const objs = store.selectedObjects;
  if (objs.length < 3) return store.showError("Select three or more objects to distribute.");
  const pos = (o: SlideObject) => (axis === "h" ? o.x : o.y);
  const len = (o: SlideObject) => (axis === "h" ? o.w : o.h);
  const sorted = [...objs].sort((a, b) => pos(a) - pos(b));
  const first = sorted[0];
  const end = Math.max(...sorted.map((o) => pos(o) + len(o)));
  const gap = (end - pos(first) - sorted.reduce((s, o) => s + len(o), 0)) / (sorted.length - 1);
  const ops: Op[] = [];
  let at = pos(first);
  for (const o of sorted) {
    const p = Math.round(at * 100) / 100;
    if (!o.locked && p !== pos(o)) ops.push({ op: "moveObject", slide: store.slideId, id: o.id, x: axis === "h" ? p : o.x, y: axis === "v" ? p : o.y });
    at += len(o) + gap;
  }
  if (ops.length) store.apply(ops);
}

function bounds(objs: SlideObject[]) {
  return {
    x: Math.min(...objs.map((o) => o.x)),
    y: Math.min(...objs.map((o) => o.y)),
    r: Math.max(...objs.map((o) => o.x + o.w)),
    b: Math.max(...objs.map((o) => o.y + o.h)),
  };
}

export function nudge(store: EditorStore, dx: number, dy: number): void {
  const objs = store.selectedObjects.filter((o) => !o.locked);
  if (!objs.length) return;
  store.apply(objs.map((o) => ({ op: "moveObject", slide: store.slideId, id: o.id, x: o.x + dx, y: o.y + dy }) as Op));
}

export function selectAll(store: EditorStore): void {
  store.select(store.slide.objects.filter((o) => !o.hidden).map((o) => o.id));
}

/** Moves each selected object one step up (+1) or down (-1) in z, or to the front/back (±Infinity). */
export function reorder(store: EditorStore, dir: number): void {
  const objs = store.slide.objects;
  const sel = new Set(store.selection);
  const ids = objs.map((o) => o.id).filter((id) => sel.has(id));
  if (!ids.length) return;
  const last = objs.length - 1;
  // Process top-down when raising so objects don't leapfrog each other.
  const order = dir > 0 ? [...ids].reverse() : ids;
  const current = objs.map((o) => o.id);
  const ops: Op[] = [];
  order.forEach((id, n) => {
    const from = current.indexOf(id);
    let to: number;
    if (dir === Infinity) to = last - n;
    else if (dir === -Infinity) to = n;
    else to = Math.max(0, Math.min(last, from + dir));
    // Don't jump over another selected object.
    if (to !== from && sel.has(current[to]) && Math.abs(dir) === 1) return;
    if (to === from) return;
    current.splice(from, 1);
    current.splice(to, 0, id);
    ops.push({ op: "reorderObject", slide: store.slideId, id, index: to });
  });
  if (ops.length) store.apply(ops);
}

export function group(store: EditorStore): void {
  if (store.selection.length < 2) return;
  const groupId = store.freshId("group");
  // Keep the selection in document order for a predictable child order.
  if (store.apply({ op: "groupObjects", slide: store.slideId, ids: store.selection, groupId })) store.select([groupId]);
}

export function ungroup(store: EditorStore): void {
  const groups = store.selectedObjects.filter((o) => o.type === "group");
  if (!groups.length) return;
  const childIds = groups.flatMap((g) => (g.type === "group" ? g.children.map((c) => c.id) : []));
  if (store.apply(groups.map((g) => ({ op: "ungroupObjects", slide: store.slideId, id: g.id }) as Op))) store.select(childIds);
}

export function addSlide(store: EditorStore): void {
  const deck = store.doc.deck();
  const index = deck.slides.findIndex((s) => s.id === store.slideId) + 1;
  const id = store.freshSlideId();
  // A new slide joins the current one's branch of the tree (a sibling), if the deck uses one.
  const parent = deck.slides[index - 1]?.parent;
  if (store.apply({ op: "addSlide", index, slide: { id, objects: [], ...(parent ? { parent } : {}) } })) store.setSlide(id);
}

/**
 * Tree navigation: makes the current slide a child of the slide before it at the same level
 * (indent), or moves it up a level (outdent). Its own sub-slides move with it.
 */
export function indentSlide(store: EditorStore, dir: 1 | -1): void {
  const slides = store.doc.deck().slides;
  const tree = buildTree(slides, store.doc.deck().size);
  const i = slides.findIndex((s) => s.id === store.slideId);
  let parent: number | null;
  if (dir > 0) {
    let j = i - 1;
    while (j >= 0 && tree.depth[j] > tree.depth[i]) j--;
    if (j < 0 || tree.depth[j] !== tree.depth[i]) return store.showError("To make this a sub-slide, put it after a slide at the same level.");
    parent = j;
  } else {
    if (tree.parent[i] < 0) return;
    parent = tree.parent[tree.parent[i]];
    if (parent < 0) parent = null;
  }
  store.apply({ op: "updateSlide", id: slides[i].id, props: { parent: parent === null ? null : slides[parent].id } });
}

export function duplicateSlide(store: EditorStore): void {
  const id = store.freshSlideId();
  if (store.apply({ op: "duplicateSlide", id: store.slideId, newId: id })) store.setSlide(id);
}

export function deleteSlide(store: EditorStore): void {
  const slides = store.doc.deck().slides;
  if (slides.length < 2) return store.showError("A deck needs at least one slide.");
  const i = slides.findIndex((s) => s.id === store.slideId);
  const next = slides[i + 1] ?? slides[i - 1];
  if (store.apply({ op: "deleteSlide", id: store.slideId })) store.setSlide(next.id);
}

export function gotoSlide(store: EditorStore, delta: number): void {
  const slides = store.doc.deck().slides;
  const i = slides.findIndex((s) => s.id === store.slideId);
  const next = slides[Math.max(0, Math.min(slides.length - 1, i + delta))];
  store.setSlide(next.id);
}
