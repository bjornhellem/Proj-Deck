// Slide pictures for places without a live canvas: the slide list and the speaker view.
// One CPU surface per Thumbnailer is reused; pixels are copied into ordinary 2D canvases, which
// also works for canvases in another window (the speaker view).
import type { Surface } from "canvaskit-wasm";
import { SlideRenderer, type CanvasKit, type Fonts, type ImageStore } from "@deck/renderer";
import type { EditorStore } from "./store";

export const THUMB_W = 192;

/** Renders thumbnails on one shared CPU surface and copies the pixels into small 2D canvases. */
export class Thumbnailer {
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

  /** Draws a slide into a 2D canvas, `width` CSS pixels wide (at up to 2× for sharp screens). */
  render(store: EditorStore, slideId: string, target: HTMLCanvasElement, width = THUMB_W) {
    const deck = store.doc.deck();
    const slide = store.doc.slide(slideId);
    if (!slide) return;
    const dpr = Math.min(2, (target.ownerDocument.defaultView ?? window).devicePixelRatio || 1);
    const w = Math.round(width * dpr);
    const h = Math.round((width * deck.size.h * dpr) / deck.size.w);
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
    // The canvas may live in another window (speaker view): use that window's ImageData.
    const ID = (target.ownerDocument.defaultView as (Window & typeof globalThis) | null)?.ImageData ?? ImageData;
    target.getContext("2d")!.putImageData(new ID(new Uint8ClampedArray(px), w, h), 0, 0);
  }

  dispose() {
    this.renderer.dispose();
    this.surface?.delete();
  }
}
