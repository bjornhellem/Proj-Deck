import { useEffect, useRef } from "react";
import type { Surface } from "canvaskit-wasm";
import { SlideRenderer, type CanvasKit, type Fonts } from "@deck/renderer";
import { ChromePainter, toSlide } from "./chrome";
import { Interaction } from "./interaction";
import type { EditorStore, View } from "./store";

const PAD = 48; // px around the slide when fitting

export function fitView(store: EditorStore, cw: number, ch: number): View {
  const { w, h } = store.doc.deck().size;
  const scale = Math.max(0.02, Math.min((cw - 2 * PAD) / w, (ch - 2 * PAD) / h));
  return { scale, ox: (cw - w * scale) / 2, oy: (ch - h * scale) / 2 };
}

interface Props {
  store: EditorStore;
  ck: CanvasKit;
  fonts: Fonts;
  interactionRef: React.MutableRefObject<Interaction | null>;
}

/** The editing canvas. Rendering is imperative (requestAnimationFrame), not React. */
export function CanvasView({ store, ck, fonts, interactionRef }: Props) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const wrap = wrapRef.current!;
    const canvas = canvasRef.current!;
    const renderer = new SlideRenderer(ck, fonts);
    const chrome = new ChromePainter(ck);
    const interaction = new Interaction(store, canvas);
    interactionRef.current = interaction;
    let surface: Surface | null = null;
    let raf = 0;
    let size = { w: 0, h: 0, dpr: 1 };

    const makeSurface = () => {
      surface?.delete();
      const dpr = window.devicePixelRatio || 1;
      const r = wrap.getBoundingClientRect();
      size = { w: r.width, h: r.height, dpr };
      canvas.width = Math.max(1, Math.round(r.width * dpr));
      canvas.height = Math.max(1, Math.round(r.height * dpr));
      canvas.style.width = `${r.width}px`;
      canvas.style.height = `${r.height}px`;
      surface = ck.MakeWebGLCanvasSurface(canvas) ?? ck.MakeSWCanvasSurface(canvas);
      if (store.fit) store.setView(fitView(store, r.width, r.height), true);
      draw();
    };

    const draw = () => {
      raf = 0;
      if (!surface) return;
      const t0 = performance.now();
      const c = surface.getCanvas();
      const v = store.view;
      const deck = store.doc.deck();
      const { w, h } = deck.size;
      c.clear(ck.Color4f(0.13, 0.15, 0.17, 1));
      c.save();
      c.scale(size.dpr, size.dpr);
      c.save();
      c.translate(v.ox, v.oy);
      c.scale(v.scale, v.scale);
      renderer.drawSlide(c, deck, store.slide);
      c.restore();
      // Dim whatever lies outside the slide (objects may extend past its edges).
      const dim = new ck.Paint();
      dim.setColorComponents(0.13, 0.15, 0.17, 0.72);
      const [x0, y0, x1, y1] = [v.ox, v.oy, v.ox + w * v.scale, v.oy + h * v.scale];
      c.drawRect(ck.LTRBRect(0, 0, size.w, y0), dim);
      c.drawRect(ck.LTRBRect(0, y1, size.w, size.h), dim);
      c.drawRect(ck.LTRBRect(0, y0, x0, y1), dim);
      c.drawRect(ck.LTRBRect(x1, y0, size.w, y1), dim);
      dim.delete();
      chrome.draw(c, store);
      c.restore();
      surface.flush();
      store.recordFrame("render", performance.now() - t0);
    };

    const invalidate = () => {
      if (!raf) raf = requestAnimationFrame(draw);
    };
    const offInvalidate = store.onInvalidate(invalidate);
    const ro = new ResizeObserver(makeSurface);
    ro.observe(wrap);

    // Pointer events.
    const down = (e: PointerEvent) => interaction.down(e);
    const move = (e: PointerEvent) => interaction.move(e);
    const up = (e: PointerEvent) => interaction.up(e);
    canvas.addEventListener("pointerdown", down);
    canvas.addEventListener("pointermove", move);
    canvas.addEventListener("pointerup", up);
    canvas.addEventListener("pointercancel", up);

    // Wheel: pan; Ctrl/Cmd+wheel (and trackpad pinch): zoom about the pointer.
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      const v = store.view;
      if (e.ctrlKey || e.metaKey) {
        const r = canvas.getBoundingClientRect();
        const sx = e.clientX - r.left;
        const sy = e.clientY - r.top;
        const [x, y] = toSlide(v, sx, sy);
        const scale = Math.min(16, Math.max(0.05, v.scale * Math.exp(-e.deltaY * 0.01)));
        // Keep the slide point under the pointer fixed.
        store.setView({ scale, ox: sx - x * scale, oy: sy - y * scale });
      } else {
        store.setView({ ...v, ox: v.ox - e.deltaX, oy: v.oy - e.deltaY });
      }
    };
    canvas.addEventListener("wheel", wheel, { passive: false });

    // Re-fit when asked (e.g. "Fit" button or a newly opened deck).
    const offFit = store.subscribe(() => {
      if (store.fit) {
        const v = fitView(store, size.w, size.h);
        const cur = store.view;
        if (v.scale !== cur.scale || v.ox !== cur.ox || v.oy !== cur.oy) store.setView(v, true);
      }
    });

    return () => {
      cancelAnimationFrame(raf);
      offInvalidate();
      offFit();
      ro.disconnect();
      canvas.removeEventListener("pointerdown", down);
      canvas.removeEventListener("pointermove", move);
      canvas.removeEventListener("pointerup", up);
      canvas.removeEventListener("pointercancel", up);
      canvas.removeEventListener("wheel", wheel);
      interactionRef.current = null;
      renderer.dispose();
      chrome.dispose();
      surface?.delete();
    };
  }, [store, ck, fonts, interactionRef]);

  return (
    <div ref={wrapRef} className="canvas-wrap">
      <canvas ref={canvasRef} data-testid="canvas" />
    </div>
  );
}
