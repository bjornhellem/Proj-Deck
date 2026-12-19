import { useEffect, useRef, useState } from "react";
import type { Surface } from "canvaskit-wasm";
import { SlideRenderer, type CanvasKit, type Fonts, type ImageStore } from "@deck/renderer";
import { buildTree } from "@deck/player";
import { addSlide, deleteSlide, duplicateSlide, indentSlide } from "./commands";
import type { EditorStore } from "./store";

const THUMB_W = 192;
/** Tree navigation: indent per level in the slide list. */
const INDENT = 14;

/** Renders thumbnails on one shared CPU surface and copies the pixels into small 2D canvases. */
class Thumbnailer {
  private surface: Surface | null = null;
  private renderer: SlideRenderer;
  private size = { w: 0, h: 0 };
  constructor(
    private ck: CanvasKit,
    fonts: Fonts,
    images: ImageStore,
  ) {
    this.renderer = new SlideRenderer(ck, fonts, images);
  }

  render(store: EditorStore, slideId: string, target: HTMLCanvasElement) {
    const deck = store.doc.deck();
    const slide = store.doc.slide(slideId);
    if (!slide) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = Math.round(THUMB_W * dpr);
    const h = Math.round((THUMB_W * deck.size.h * dpr) / deck.size.w);
    if (!this.surface || this.size.w !== w || this.size.h !== h) {
      this.surface?.delete();
      this.surface = this.ck.MakeSurface(w, h);
      this.size = { w, h };
    }
    const s = this.surface!;
    const c = s.getCanvas();
    c.save();
    c.scale(w / deck.size.w, h / deck.size.h);
    // No DOM here: show video posters and embed fallback images instead.
    this.renderer.drawSlide(c, deck, slide, { media: "poster" });
    c.restore();
    s.flush();
    const img = s.makeImageSnapshot();
    const px = img.readPixels(0, 0, { width: w, height: h, colorType: this.ck.ColorType.RGBA_8888, alphaType: this.ck.AlphaType.Unpremul, colorSpace: this.ck.ColorSpace.SRGB });
    img.delete();
    if (!px) return;
    target.width = w;
    target.height = h;
    target.getContext("2d")!.putImageData(new ImageData(new Uint8ClampedArray(px), w, h), 0, 0);
  }

  dispose() {
    this.renderer.dispose();
    this.surface?.delete();
  }
}

interface Props {
  store: EditorStore;
  ck: CanvasKit;
  fonts: Fonts;
}

export function SlideList({ store, ck, fonts }: Props) {
  const slides = store.doc.deck().slides;
  const tree = buildTree(slides, store.doc.deck().size);
  const canvases = useRef(new Map<string, HTMLCanvasElement>());
  const thumbs = useRef<Thumbnailer | null>(null);
  const [dragId, setDragId] = useState<string | null>(null);
  const [dropIndex, setDropIndex] = useState<number | null>(null);

  useEffect(() => {
    thumbs.current = new Thumbnailer(ck, fonts, store.images);
    return () => thumbs.current?.dispose();
  }, [ck, fonts, store]);

  // Redraw stale thumbnails shortly after edits settle (not during drags).
  useEffect(() => {
    const t = setTimeout(() => {
      for (const id of [...store.staleThumbs]) {
        const el = canvases.current.get(id);
        if (el && thumbs.current) {
          thumbs.current.render(store, id, el);
          store.staleThumbs.delete(id);
        }
      }
    }, 120);
    return () => clearTimeout(t);
  });

  const drop = () => {
    if (dragId !== null && dropIndex !== null) {
      const from = slides.findIndex((s) => s.id === dragId);
      const to = dropIndex > from ? dropIndex - 1 : dropIndex;
      if (to !== from) store.apply({ op: "moveSlide", id: dragId, index: to });
    }
    setDragId(null);
    setDropIndex(null);
  };

  return (
    <aside className="slide-list" data-testid="slide-list">
      <div className="slide-list-items" onDragOver={(e) => e.preventDefault()} onDrop={drop}>
        {slides.map((s, i) => (
          <div
            style={tree.active ? { paddingLeft: Math.min(tree.depth[i], 4) * INDENT } : undefined}
            key={s.id}
            className={`thumb ${s.id === store.slideId ? "current" : ""} ${dropIndex === i ? "drop-before" : ""} ${dropIndex === slides.length && i === slides.length - 1 ? "drop-after" : ""}`}
            draggable
            onDragStart={() => setDragId(s.id)}
            onDragOver={(e) => {
              const r = e.currentTarget.getBoundingClientRect();
              setDropIndex(e.clientY < r.top + r.height / 2 ? i : i + 1);
            }}
            onDragEnd={() => {
              setDragId(null);
              setDropIndex(null);
            }}
            onClick={() => store.setSlide(s.id)}
            data-testid={`thumb-${s.id}`}
          >
            <span className="thumb-num">{i + 1}</span>
            <canvas
              ref={(el) => {
                if (el && !canvases.current.has(s.id)) store.staleThumbs.add(s.id);
                if (el) canvases.current.set(s.id, el);
                else canvases.current.delete(s.id);
              }}
              style={{ width: THUMB_W - (tree.active ? Math.min(tree.depth[i], 4) * INDENT : 0), aspectRatio: `${store.doc.deck().size.w} / ${store.doc.deck().size.h}` }}
            />
            {s.transition?.type === "morph" && <span className="badge" title="Morph transition">M</span>}
            {tree.active && i === tree.agenda && (
              <span className="badge agenda" title="Agenda: the A key returns here when presenting">
                A
              </span>
            )}
          </div>
        ))}
      </div>
      <div className="slide-list-actions">
        <button onClick={() => addSlide(store)} title="New slide">+ Slide</button>
        <button onClick={() => duplicateSlide(store)} title="Duplicate slide">Duplicate</button>
        <button onClick={() => deleteSlide(store)} title="Delete slide">Delete</button>
        <button onClick={() => indentSlide(store, 1)} title="Make this a sub-slide of the slide above (tree navigation)" data-testid="slide-indent">
          Indent →
        </button>
        <button onClick={() => indentSlide(store, -1)} title="Move this slide up a level" data-testid="slide-outdent">
          ← Outdent
        </button>
      </div>
    </aside>
  );
}
