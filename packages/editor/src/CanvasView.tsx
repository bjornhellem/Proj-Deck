import { useEffect, useRef } from "react";
import type { Surface } from "canvaskit-wasm";
import { DomOverlay, SlideRenderer, type Assets, type CanvasKit, type Fonts } from "@deck/renderer";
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
  /** Files dropped on the canvas, with the slide point they landed on. */
  onDropFiles?: (files: File[], at: [number, number]) => void;
}

/**
 * The editing canvas, in three stacked layers, all updated in the same frame:
 * 1. CanvasKit canvas: the slide (shapes, text, images);
 * 2. DOM overlay: <video> and <iframe> objects, same view transform;
 * 3. Canvas2D chrome: dimming outside the slide, selection, handles, guides.
 *    It receives the pointer events.
 * Rendering is imperative (requestAnimationFrame), not React.
 */
export function CanvasView({ store, ck, fonts, interactionRef, onDropFiles }: Props) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const sceneRef = useRef<HTMLCanvasElement>(null);
  const chromeRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const wrap = wrapRef.current!;
    const scene = sceneRef.current!;
    const chromeCanvas = chromeRef.current!;
    const g = chromeCanvas.getContext("2d")!;
    const renderer = new SlideRenderer(ck, fonts, store.images);
    const chrome = new ChromePainter();
    const interaction = new Interaction(store, chromeCanvas);
    interactionRef.current = interaction;
    store.canvasHost = wrap;
    let overlay: DomOverlay | null = null;
    let overlayAssets: Assets | null = null;
    let surface: Surface | null = null;
    let raf = 0;
    let size = { w: 0, h: 0, dpr: 1 };

    const makeSurface = () => {
      surface?.delete();
      const dpr = window.devicePixelRatio || 1;
      const r = wrap.getBoundingClientRect();
      size = { w: r.width, h: r.height, dpr };
      for (const c of [scene, chromeCanvas]) {
        c.width = Math.max(1, Math.round(r.width * dpr));
        c.height = Math.max(1, Math.round(r.height * dpr));
        c.style.width = `${r.width}px`;
        c.style.height = `${r.height}px`;
      }
      surface = ck.MakeWebGLCanvasSurface(scene) ?? ck.MakeSWCanvasSurface(scene);
      if (store.fit) store.setView(fitView(store, r.width, r.height), true);
      draw();
    };

    const draw = () => {
      raf = 0;
      if (!surface) return;
      const t0 = performance.now();
      const v = store.view;
      const deck = store.doc.deck();
      const slide = store.slide;

      // 1. Slide.
      const c = surface.getCanvas();
      c.clear(ck.TRANSPARENT); // the app's glass backdrop shows around the slide
      c.save();
      c.scale(size.dpr, size.dpr);
      c.translate(v.ox, v.oy);
      c.scale(v.scale, v.scale);
      // The object being edited is shown by the text editor instead.
      const editing = store.textSession;
      renderer.drawSlide(c, deck, slide, { media: "skip", skip: editing ? new Set([editing.id]) : undefined });
      c.restore();
      surface.flush();

      // 2. Media (recreated when another deck, with other assets, is opened).
      if (overlayAssets !== store.assets) {
        overlay?.dispose();
        overlay = new DomOverlay(wrap, { assets: store.assets, live: false });
        wrap.insertBefore(overlay.root, chromeCanvas);
        overlayAssets = store.assets;
      }
      overlay!.update(slide.objects, v);

      // 3. Chrome.
      g.setTransform(size.dpr, 0, 0, size.dpr, 0, 0);
      g.clearRect(0, 0, size.w, size.h);
      chrome.draw(g, store, size);
      editing?.position(v);
      store.recordFrame("render", performance.now() - t0);
    };

    const invalidate = () => {
      if (!raf) raf = requestAnimationFrame(draw);
    };
    const offInvalidate = store.onInvalidate(invalidate);
    const ro = new ResizeObserver(makeSurface);
    ro.observe(wrap);

    // Pointer events go to the top (chrome) canvas.
    const down = (e: PointerEvent) => interaction.down(e);
    const move = (e: PointerEvent) => interaction.move(e);
    const up = (e: PointerEvent) => interaction.up(e);
    chromeCanvas.addEventListener("pointerdown", down);
    chromeCanvas.addEventListener("pointermove", move);
    chromeCanvas.addEventListener("pointerup", up);
    chromeCanvas.addEventListener("pointercancel", up);
    const dbl = (e: MouseEvent) => interaction.doubleClick(e);
    chromeCanvas.addEventListener("dblclick", dbl);

    // Wheel: pan; Ctrl/Cmd+wheel (and trackpad pinch): zoom about the pointer.
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      const v = store.view;
      if (e.ctrlKey || e.metaKey) {
        const r = chromeCanvas.getBoundingClientRect();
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
    chromeCanvas.addEventListener("wheel", wheel, { passive: false });

    // Media files dropped on the canvas are inserted where they land.
    const dragOver = (e: DragEvent) => {
      if (e.dataTransfer?.types.includes("Files")) e.preventDefault();
    };
    const drop = (e: DragEvent) => {
      const files = [...(e.dataTransfer?.files ?? [])].filter((f) => /^(image|video)\//.test(f.type));
      if (!files.length || !onDropFiles) return;
      e.preventDefault();
      e.stopPropagation();
      const r = chromeCanvas.getBoundingClientRect();
      onDropFiles(files, toSlide(store.view, e.clientX - r.left, e.clientY - r.top));
    };
    chromeCanvas.addEventListener("dragover", dragOver);
    chromeCanvas.addEventListener("drop", drop);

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
      chromeCanvas.removeEventListener("pointerdown", down);
      chromeCanvas.removeEventListener("pointermove", move);
      chromeCanvas.removeEventListener("pointerup", up);
      chromeCanvas.removeEventListener("pointercancel", up);
      chromeCanvas.removeEventListener("dblclick", dbl);
      store.endTextEdit();
      store.canvasHost = null;
      chromeCanvas.removeEventListener("wheel", wheel);
      chromeCanvas.removeEventListener("dragover", dragOver);
      chromeCanvas.removeEventListener("drop", drop);
      interactionRef.current = null;
      overlay?.dispose();
      renderer.dispose();
      surface?.delete();
    };
  }, [store, ck, fonts, interactionRef, onDropFiles]);

  return (
    <div ref={wrapRef} className="canvas-wrap">
      <canvas ref={sceneRef} />
      <canvas ref={chromeRef} data-testid="canvas" className="chrome" />
    </div>
  );
}
