// Selection chrome: outlines, resize/rotate handles, snap guides, marquee.
// Geometry is computed in slide units, then mapped to screen (CSS px) for drawing
// and hit-testing, so handles stay the same on-screen size at any zoom.
import type { Canvas, CanvasKit, Paint } from "canvaskit-wasm";
import { rotatePoint, type SlideObject } from "@deck/core-wasm";
import type { EditorStore, View } from "./store";

export const HANDLE_SIZE = 9; // px
export const HANDLE_HIT = 8; // px from handle centre
export const ROTATE_OFFSET = 28; // px above the top edge

export type HandleHit = { kind: "resize"; hx: number; hy: number } | { kind: "rotate" };

export const toScreen = (v: View, x: number, y: number): [number, number] => [x * v.scale + v.ox, y * v.scale + v.oy];
export const toSlide = (v: View, sx: number, sy: number): [number, number] => [(sx - v.ox) / v.scale, (sy - v.oy) / v.scale];

/** A point on the object's box given in box fractions (0..1), rotated, in slide units. */
function boxPoint(o: SlideObject, fx: number, fy: number, dyPx = 0, v?: View): [number, number] {
  const cx = o.x + o.w / 2;
  const cy = o.y + o.h / 2;
  const off = v ? dyPx / v.scale : 0;
  return rotatePoint(o.x + fx * o.w, o.y + fy * o.h + off, cx, cy, o.rotation ?? 0);
}

/** Handles of a single selected object, in screen px. */
export function handlePositions(o: SlideObject, v: View): { hit: HandleHit; x: number; y: number }[] {
  const out: { hit: HandleHit; x: number; y: number }[] = [];
  for (const hy of [-1, 0, 1])
    for (const hx of [-1, 0, 1]) {
      if (hx === 0 && hy === 0) continue;
      const [x, y] = toScreen(v, ...boxPoint(o, (hx + 1) / 2, (hy + 1) / 2));
      out.push({ hit: { kind: "resize", hx, hy }, x, y });
    }
  const [rx, ry] = toScreen(v, ...boxPoint(o, 0.5, 0, -ROTATE_OFFSET, v));
  out.push({ hit: { kind: "rotate" }, x: rx, y: ry });
  return out;
}

export function hitHandle(o: SlideObject, v: View, sx: number, sy: number): HandleHit | null {
  // Rotate handle last in the list but checked first: it's outside the box.
  const hs = handlePositions(o, v).reverse();
  for (const h of hs) if (Math.hypot(h.x - sx, h.y - sy) <= HANDLE_HIT) return h.hit;
  return null;
}

/** CSS cursor for a handle, accounting for the object's rotation. */
export function handleCursor(hit: HandleHit, rotation: number): string {
  if (hit.kind === "rotate") return "grab";
  // Direction of the handle from the centre, rotated, folded into 0..180°.
  const angle = (((Math.atan2(hit.hy, hit.hx) * 180) / Math.PI + rotation) % 180 + 180) % 180;
  const cursors = ["ew-resize", "nwse-resize", "ns-resize", "nesw-resize"];
  return cursors[Math.round(angle / 45) % 4];
}

export class ChromePainter {
  private line: Paint;
  private fill: Paint;
  constructor(private ck: CanvasKit) {
    this.line = new ck.Paint();
    this.line.setAntiAlias(true);
    this.line.setStyle(ck.PaintStyle.Stroke);
    this.fill = new ck.Paint();
    this.fill.setAntiAlias(true);
  }

  /** Draws in CSS px (the caller has applied the devicePixelRatio scale). */
  draw(canvas: Canvas, store: EditorStore): void {
    const { ck } = this;
    const v = store.view;
    const sel = store.selectedObjects;
    const accent: [number, number, number, number] = [0.2, 0.55, 1, 1];

    for (const o of sel) {
      this.outline(canvas, o, v, accent, 1.5);
    }
    if (sel.length > 1) {
      const b = store.doc.bounds(store.slideId, store.selection);
      if (b) {
        const [x0, y0] = toScreen(v, b.x, b.y);
        const [x1, y1] = toScreen(v, b.x + b.w, b.y + b.h);
        this.stroke(accent, 1, 0.6);
        canvas.drawRect(ck.LTRBRect(x0, y0, x1, y1), this.line);
      }
    }
    if (sel.length === 1 && !sel[0].locked) {
      const o = sel[0];
      const hs = handlePositions(o, v);
      // Stem from the top-centre to the rotate handle.
      const [tx, ty] = toScreen(v, ...boxPoint(o, 0.5, 0));
      const rot = hs[hs.length - 1];
      this.stroke(accent, 1.5);
      canvas.drawLine(tx, ty, rot.x, rot.y, this.line);
      for (const h of hs) {
        const s = HANDLE_SIZE / 2;
        const r = ck.LTRBRect(h.x - s, h.y - s, h.x + s, h.y + s);
        this.fill.setColorComponents(1, 1, 1, 1);
        if (h.hit.kind === "rotate") canvas.drawOval(r, this.fill);
        else canvas.drawRect(r, this.fill);
        this.stroke(accent, 1.5);
        if (h.hit.kind === "rotate") canvas.drawOval(r, this.line);
        else canvas.drawRect(r, this.line);
      }
    }

    // Snap guides.
    this.stroke([1, 0.18, 0.5, 1], 1);
    for (const g of store.overlay.guides) {
      if (g.axis === "x") {
        const [x, y0] = toScreen(v, g.pos, g.from);
        const [, y1] = toScreen(v, g.pos, g.to);
        canvas.drawLine(x, y0, x, y1, this.line);
      } else {
        const [x0, y] = toScreen(v, g.from, g.pos);
        const [x1] = toScreen(v, g.to, g.pos);
        canvas.drawLine(x0, y, x1, y, this.line);
      }
    }

    const m = store.overlay.marquee;
    if (m) {
      const [x0, y0] = toScreen(v, m.x0, m.y0);
      const [x1, y1] = toScreen(v, m.x1, m.y1);
      const r = ck.LTRBRect(Math.min(x0, x1), Math.min(y0, y1), Math.max(x0, x1), Math.max(y0, y1));
      this.fill.setColorComponents(0.2, 0.55, 1, 0.12);
      canvas.drawRect(r, this.fill);
      this.stroke(accent, 1);
      canvas.drawRect(r, this.line);
    }
  }

  private outline(canvas: Canvas, o: SlideObject, v: View, c: [number, number, number, number], width: number) {
    const pts = [boxPoint(o, 0, 0), boxPoint(o, 1, 0), boxPoint(o, 1, 1), boxPoint(o, 0, 1)].map(([x, y]) => toScreen(v, x, y));
    this.stroke(c, width);
    for (let i = 0; i < 4; i++) {
      const [a, b] = [pts[i], pts[(i + 1) % 4]];
      canvas.drawLine(a[0], a[1], b[0], b[1], this.line);
    }
  }

  private stroke(c: [number, number, number, number], width: number, alpha = 1) {
    this.line.setStrokeWidth(width);
    this.line.setColorComponents(c[0], c[1], c[2], c[3] * alpha);
  }

  dispose(): void {
    this.line.delete();
    this.fill.delete();
  }
}
