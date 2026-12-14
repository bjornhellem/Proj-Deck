// Decoded images for CanvasKit, loaded on demand and cached by source.
import type { CanvasKit, Image } from "canvaskit-wasm";
import type { Assets } from "./assets";

type Entry = { state: "loading" } | { state: "ready"; image: Image } | { state: "failed"; error: string };

export class ImageStore {
  private entries = new Map<string, Entry>();

  /**
   * @param onLoad called when an image finishes loading, so views can redraw.
   */
  constructor(
    private ck: CanvasKit,
    public assets: Assets,
    private onLoad: () => void = () => {},
  ) {}

  /** The image if it's ready; otherwise starts loading it and returns null. */
  get(src: string): Image | null {
    const e = this.entries.get(src);
    if (e?.state === "ready") return e.image;
    if (!e) void this.load(src);
    return null;
  }

  failed(src: string): boolean {
    return this.entries.get(src)?.state === "failed";
  }

  /** Resolves when the image is loaded (or failed). */
  async whenLoaded(src: string): Promise<Image | null> {
    if (!this.entries.has(src)) await this.load(src);
    while (this.entries.get(src)?.state === "loading") await new Promise((r) => setTimeout(r, 10));
    const e = this.entries.get(src);
    return e?.state === "ready" ? e.image : null;
  }

  setListener(onLoad: () => void): void {
    this.onLoad = onLoad;
  }

  private async load(src: string) {
    this.entries.set(src, { state: "loading" });
    try {
      const bytes = await this.assets.bytes(src);
      let img = this.ck.MakeImageFromEncoded(bytes);
      if (!img && typeof createImageBitmap === "function") {
        // Formats Skia can't decode (e.g. SVG, AVIF): let the browser decode them.
        const bmp = await createImageBitmap(new Blob([bytes as BlobPart]));
        img = this.ck.MakeImageFromCanvasImageSource(bmp);
        bmp.close();
      }
      if (!img) throw new Error("unsupported image format");
      // Mipmaps keep downscaled images smooth.
      const mip = img.makeCopyWithDefaultMipmaps();
      img.delete();
      this.entries.set(src, { state: "ready", image: mip });
    } catch (e) {
      this.entries.set(src, { state: "failed", error: String(e) });
    }
    this.onLoad();
  }

  /** Drop everything (e.g. after opening another deck). */
  clear(): void {
    this.entries.forEach((e) => e.state === "ready" && e.image.delete());
    this.entries.clear();
  }
}
