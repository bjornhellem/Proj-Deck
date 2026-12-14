// Selection chrome: outlines, resize/rotate handles, snap guides, marquee.
// Geometry is computed in slide units, then mapped to screen (CSS px) for drawing
// and hit-testing, so handles stay the same on-screen size at any zoom.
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

/**
 * Draws the chrome with Canvas2D on a transparent canvas stacked above the
 * slide canvas and the DOM media layer, so handles stay visible over videos.
 */
export class ChromePainter {
  /** Draws in CSS px (the caller has applied the devicePixelRatio scale). */
  draw(g: CanvasRenderingContext2D, store: EditorStore, size: { w: number; h: number }): void {
    const v = store.view;
    const deck = store.doc.deck();
    const accent = "#338cff";

    // Dim everything outside the slide (objects and media may extend past it).
    const [x0, y0] = toScreen(v, 0, 0);
    const [x1, y1] = toScreen(v, deck.size.w, deck.size.h);
    g.fillStyle = "rgba(33, 38, 43, 0.72)";
    g.beginPath();
    g.rect(0, 0, size.w, size.h);
    g.rect(x0, y0, x1 - x0, y1 - y0);
    g.fill("evenodd");

    const sel = store.selectedObjects;
    g.lineWidth = 1.5;
    g.strokeStyle = accent;
    for (const o of sel) this.outline(g, o, v);
    if (sel.length > 1) {
      const b = store.doc.bounds(store.slideId, store.selection);
      if (b) {
        const [bx0, by0] = toScreen(v, b.x, b.y);
        const [bx1, by1] = toScreen(v, b.x + b.w, b.y + b.h);
        g.globalAlpha = 0.6;
        g.lineWidth = 1;
        g.strokeRect(bx0, by0, bx1 - bx0, by1 - by0);
        g.globalAlpha = 1;
      }
    }
    if (sel.length === 1 && !sel[0].locked && !store.textSession) {
      const o = sel[0];
      const hs = handlePositions(o, v);
      // Stem from the top-centre to the rotate handle.
      const [tx, ty] = toScreen(v, ...boxPoint(o, 0.5, 0));
      const rot = hs[hs.length - 1];
      g.lineWidth = 1.5;
      g.beginPath();
      g.moveTo(tx, ty);
      g.lineTo(rot.x, rot.y);
      g.stroke();
      const s = HANDLE_SIZE / 2;
      for (const h of hs) {
        g.beginPath();
        if (h.hit.kind === "rotate") g.arc(h.x, h.y, s, 0, Math.PI * 2);
        else g.rect(h.x - s, h.y - s, HANDLE_SIZE, HANDLE_SIZE);
        g.fillStyle = "#fff";
        g.fill();
        g.stroke();
      }
    }

    // Snap guides.
    g.strokeStyle = "#ff2e80";
    g.lineWidth = 1;
    g.beginPath();
    for (const gd of store.overlay.guides) {
      if (gd.axis === "x") {
        const [x, ya] = toScreen(v, gd.pos, gd.from);
        const [, yb] = toScreen(v, gd.pos, gd.to);
        g.moveTo(x, ya);
        g.lineTo(x, yb);
      } else {
        const [xa, y] = toScreen(v, gd.from, gd.pos);
        const [xb] = toScreen(v, gd.to, gd.pos);
        g.moveTo(xa, y);
        g.lineTo(xb, y);
      }
    }
    g.stroke();

    const m = store.overlay.marquee;
    if (m) {
      const [mx0, my0] = toScreen(v, m.x0, m.y0);
      const [mx1, my1] = toScreen(v, m.x1, m.y1);
      g.fillStyle = "rgba(51, 140, 255, 0.12)";
      g.fillRect(Math.min(mx0, mx1), Math.min(my0, my1), Math.abs(mx1 - mx0), Math.abs(my1 - my0));
      g.strokeStyle = accent;
      g.strokeRect(Math.min(mx0, mx1), Math.min(my0, my1), Math.abs(mx1 - mx0), Math.abs(my1 - my0));
    }
  }

  private outline(g: CanvasRenderingContext2D, o: SlideObject, v: View) {
    const pts = [boxPoint(o, 0, 0), boxPoint(o, 1, 0), boxPoint(o, 1, 1), boxPoint(o, 0, 1)].map(([x, y]) => toScreen(v, x, y));
    g.beginPath();
    g.moveTo(...pts[0]);
    for (let i = 1; i < 4; i++) g.lineTo(...pts[i]);
    g.closePath();
    g.stroke();
  }
}
