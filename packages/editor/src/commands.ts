// User-level commands. Each one turns into a batch of ops (one undo step).
import type { Op, SlideObject } from "@deck/core-wasm";
import type { EditorStore } from "./store";

export type ShapeKind = "rect" | "ellipse" | "star" | "text";

const STAR = "M50 0 L61 35 L98 35 L68 57 L79 91 L50 70 L21 91 L32 57 L2 35 L39 35 Z";

export function addShape(store: EditorStore, kind: ShapeKind): void {
  const { w: sw, h: sh } = store.doc.deck().size;
  const base = kind === "star" ? "star" : kind;
  const id = store.freshId(base);
  const [w, h] = kind === "text" ? [600, 120] : [300, 300];
  const common = { id, x: Math.round((sw - w) / 2), y: Math.round((sh - h) / 2), w, h };
  const object: SlideObject =
    kind === "rect"
      ? { ...common, type: "rect", radius: 24, fill: "theme.accent" }
      : kind === "ellipse"
        ? { ...common, type: "ellipse", fill: "theme.accent" }
        : kind === "star"
          ? { ...common, type: "path", d: STAR, fill: "theme.accent" }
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

/** Copies the selection with fresh ids, offset a little. */
export function duplicateSelection(store: EditorStore): void {
  const objs = store.selectedObjects;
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
    const c = renumber(o);
    c.x += 20;
    c.y += 20;
    newIds.push(c.id);
    ops.push({ op: "addObject", slide: store.slideId, object: c });
  }
  if (store.apply(ops)) store.select(newIds);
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
  if (store.apply({ op: "addSlide", index, slide: { id, objects: [] } })) store.setSlide(id);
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
