// Pointer interaction on the canvas: select, marquee, move, resize, rotate.
//
// Each gesture is one transaction (`begin` on start, `commit` on pointer-up,
// `cancel` on Escape), so it is one undo step however many frames it lasts.
// Pointer moves are coalesced to one update per animation frame.
import { SNAP_END, SNAP_START, angleDeg, resizeBox, type Box, type Op } from "@deck/core-wasm";
import { handleCursor, hitHandle, toSlide, type HandleHit } from "./chrome";
import type { EditorStore } from "./store";

const SNAP_PX = 6; // snap distance in screen px
const DRAG_START_PX = 3; // movement before a press becomes a drag
const round = (v: number) => Math.round(v * 100) / 100;

type Gesture =
  | { kind: "none" }
  | { kind: "press"; sx: number; sy: number; x: number; y: number; additive: boolean; hit: string | null }
  | { kind: "move"; x0: number; y0: number; starts: Map<string, { x: number; y: number }>; bounds: Box }
  | { kind: "resize"; id: string; start: Box; rotation: number; hx: number; hy: number }
  | { kind: "rotate"; id: string; cx: number; cy: number; start: number; last: number; turned: number }
  | { kind: "marquee"; x0: number; y0: number; base: string[] };

interface Mods {
  shift: boolean;
  alt: boolean;
  /** Ctrl/Cmd: temporarily disable snapping. */
  noSnap: boolean;
}

export class Interaction {
  private g: Gesture = { kind: "none" };
  private pending: { sx: number; sy: number; mods: Mods } | null = null;
  private raf = 0;

  constructor(
    private store: EditorStore,
    private el: HTMLElement,
  ) {}

  get active(): boolean {
    return this.g.kind !== "none";
  }

  down(e: PointerEvent): void {
    if (e.button !== 0) return;
    const { store } = this;
    // A click outside the text being edited ends the edit (and is handled normally).
    store.endTextEdit();
    const [sx, sy] = this.local(e);
    const [x, y] = toSlide(store.view, sx, sy);
    this.el.setPointerCapture(e.pointerId);

    // 1. A handle of the single selected object?
    const sel = store.selectedObjects;
    if (sel.length === 1 && !sel[0].locked) {
      const h = hitHandle(sel[0], store.view, sx, sy);
      if (h) return this.startHandle(sel[0].id, h, x, y);
    }
    // 2. An object? (tolerance in slide units so thin shapes stay clickable)
    const hit = store.doc.hitTest(store.slideId, x, y, 3 / store.view.scale);
    const additive = e.shiftKey;
    if (hit) {
      if (additive) {
        // Shift-click toggles membership; no drag.
        store.select(store.selection.includes(hit) ? store.selection.filter((i) => i !== hit) : [...store.selection, hit]);
      } else if (!store.selection.includes(hit)) {
        store.select([hit]);
      }
    } else if (!additive) {
      store.select([]);
    }
    this.g = { kind: "press", sx, sy, x, y, additive, hit };
  }

  move(e: PointerEvent): void {
    const [sx, sy] = this.local(e);
    if (this.g.kind === "none") return this.hover(sx, sy);
    this.pending = { sx, sy, mods: { shift: e.shiftKey, alt: e.altKey, noSnap: e.metaKey || e.ctrlKey } };
    if (!this.raf) this.raf = requestAnimationFrame(() => this.flush());
  }

  up(e: PointerEvent): void {
    if (this.raf) {
      cancelAnimationFrame(this.raf);
      this.flush();
    }
    const { store } = this;
    const g = this.g;
    this.g = { kind: "none" };
    if (this.el.hasPointerCapture(e.pointerId)) this.el.releasePointerCapture(e.pointerId);
    if (g.kind === "move" || g.kind === "resize" || g.kind === "rotate") {
      store.commit();
    } else if (g.kind === "marquee") {
      store.setOverlay({ marquee: null });
      store.emit();
    } else if (g.kind === "press" && g.hit && !g.additive && store.selection.length > 1) {
      // Plain click on an already-selected object in a multi-selection: select just it.
      store.select([g.hit]);
    }
    store.setOverlay({ guides: [] });
  }

  /** Double-click on a text object edits it in place. */
  doubleClick(e: MouseEvent): void {
    const { store } = this;
    const [sx, sy] = this.local(e as PointerEvent);
    const [x, y] = toSlide(store.view, sx, sy);
    const hit = store.doc.hitTest(store.slideId, x, y, 3 / store.view.scale);
    if (hit && store.object(hit)?.type === "text") store.startTextEdit(hit);
  }

  /** Escape: abandon the gesture and revert its edits. */
  cancel(): boolean {
    const g = this.g;
    if (g.kind === "none") return false;
    this.g = { kind: "none" };
    if (g.kind === "move" || g.kind === "resize" || g.kind === "rotate") this.store.cancel();
    this.store.setOverlay({ guides: [], marquee: null });
    return true;
  }

  private startHandle(id: string, h: HandleHit, x: number, y: number) {
    const o = this.store.object(id)!;
    this.store.begin();
    if (h.kind === "resize") {
      this.g = { kind: "resize", id, start: { x: o.x, y: o.y, w: o.w, h: o.h }, rotation: o.rotation ?? 0, hx: h.hx, hy: h.hy };
    } else {
      const cx = o.x + o.w / 2;
      const cy = o.y + o.h / 2;
      this.g = { kind: "rotate", id, cx, cy, start: o.rotation ?? 0, last: angleDeg(cx, cy, x, y), turned: 0 };
    }
  }

  private flush() {
    this.raf = 0;
    const p = this.pending;
    if (!p) return;
    this.pending = null;
    const t0 = performance.now();
    this.step(p.sx, p.sy, p.mods);
    this.store.recordFrame("apply", performance.now() - t0);
  }

  private step(sx: number, sy: number, mods: Mods): void {
    const { store } = this;
    const v = store.view;
    const [x, y] = toSlide(v, sx, sy);
    const g = this.g;
    const threshold = mods.noSnap ? 0 : SNAP_PX / v.scale;

    if (g.kind === "press") {
      if (Math.hypot(sx - g.sx, sy - g.sy) < DRAG_START_PX) return;
      if (g.hit && !g.additive) {
        // Start moving the (unlocked) selection.
        const objs = store.selectedObjects.filter((o) => !o.locked);
        const bounds = store.doc.bounds(store.slideId, objs.map((o) => o.id));
        if (!objs.length || !bounds) return void (this.g = { kind: "none" });
        store.begin();
        this.g = { kind: "move", x0: g.x, y0: g.y, starts: new Map(objs.map((o) => [o.id, { x: o.x, y: o.y }])), bounds };
      } else {
        this.g = { kind: "marquee", x0: g.x, y0: g.y, base: g.additive ? store.selection : [] };
      }
      return this.step(sx, sy, mods);
    }

    if (g.kind === "move") {
      let dx = x - g.x0;
      let dy = y - g.y0;
      if (mods.shift) Math.abs(dx) > Math.abs(dy) ? (dy = 0) : (dx = 0); // constrain to an axis
      const proposed = { ...g.bounds, x: g.bounds.x + dx, y: g.bounds.y + dy };
      const snap = store.doc.snap(store.slideId, [...g.starts.keys()], proposed, threshold);
      dx += snap.dx;
      dy += snap.dy;
      const ops: Op[] = [];
      for (const [id, s] of g.starts) ops.push({ op: "moveObject", slide: store.slideId, id, x: round(s.x + dx), y: round(s.y + dy) });
      store.apply(ops, { emit: false });
      store.setOverlay({ guides: snap.guides });
      return;
    }

    if (g.kind === "resize") {
      let b = resizeBox(g.start, g.rotation, g.hx, g.hy, x, y, { keepAspect: mods.shift, fromCenter: mods.alt, minSize: 1 });
      let guides: typeof store.overlay.guides = [];
      // Snap the moving edges when the box is axis-aligned and free-form.
      if (g.rotation % 360 === 0 && !mods.shift && threshold > 0) {
        const maskX = g.hx === 1 ? SNAP_END : g.hx === -1 ? SNAP_START : 0;
        const maskY = g.hy === 1 ? SNAP_END : g.hy === -1 ? SNAP_START : 0;
        const s = store.doc.snap(store.slideId, [g.id], b, threshold, maskX, maskY);
        b = { ...b };
        if (g.hx === 1) b.w += s.dx;
        if (g.hx === -1) (b.x += s.dx), (b.w -= s.dx);
        if (g.hy === 1) b.h += s.dy;
        if (g.hy === -1) (b.y += s.dy), (b.h -= s.dy);
        guides = s.guides;
      }
      store.apply({ op: "resizeObject", slide: store.slideId, id: g.id, x: round(b.x), y: round(b.y), w: round(Math.max(1, b.w)), h: round(Math.max(1, b.h)) }, { emit: false });
      store.setOverlay({ guides });
      return;
    }

    if (g.kind === "rotate") {
      // Accumulate the change in pointer angle around the centre since the last
      // frame (wrapped to -180..180), so several full turns keep counting.
      const a = angleDeg(g.cx, g.cy, x, y);
      g.turned += ((((a - g.last + 180) % 360) + 360) % 360) - 180;
      g.last = a;
      let r = g.start + g.turned;
      if (mods.shift) r = Math.round(r / 15) * 15;
      store.apply({ op: "rotateObject", slide: store.slideId, id: g.id, rotation: Math.round(r * 10) / 10 }, { emit: false });
      return;
    }

    if (g.kind === "marquee") {
      store.setOverlay({ marquee: { x0: g.x0, y0: g.y0, x1: x, y1: y } });
      const inside = store.doc.marquee(store.slideId, g.x0, g.y0, x, y);
      const ids = [...new Set([...g.base, ...inside])];
      if (ids.join() !== store.selection.join()) {
        store.selection = ids;
        store.invalidate();
      }
    }
  }

  private hover(sx: number, sy: number) {
    const { store } = this;
    const sel = store.selectedObjects;
    let cursor = "default";
    if (sel.length === 1 && !sel[0].locked) {
      const h = hitHandle(sel[0], store.view, sx, sy);
      if (h) cursor = handleCursor(h, sel[0].rotation ?? 0);
    }
    if (cursor === "default") {
      const [x, y] = toSlide(store.view, sx, sy);
      const hit = store.doc.hitTest(store.slideId, x, y, 3 / store.view.scale);
      if (hit) cursor = store.object(hit)?.locked ? "default" : "move";
    }
    this.el.style.cursor = cursor;
  }

  private local(e: PointerEvent): [number, number] {
    const r = this.el.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  }
}
