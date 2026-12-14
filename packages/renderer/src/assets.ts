// Where asset bytes come from: files held in memory (from a .deck zip or
// inserted in the editor) or URLs resolved against the deck's location.
import { isRelativeAsset, mimeFor, type AssetMap } from "@deck/core-wasm";

export class Assets {
  /** In-memory files by deck path ("assets/x.png"). */
  readonly files: AssetMap;
  private blobUrls = new Map<string, string>();
  private listeners = new Set<() => void>();

  /**
   * @param base URL the deck was loaded from; relative paths not held in memory resolve against it.
   */
  constructor(
    files: AssetMap = new Map(),
    readonly base: string | null = null,
  ) {
    this.files = files;
  }

  /** A URL the browser can load, or null if the asset can't be found. */
  url(src: string): string | null {
    if (!isRelativeAsset(src)) return src;
    const data = this.files.get(src);
    if (data) {
      let u = this.blobUrls.get(src);
      if (!u) {
        u = URL.createObjectURL(new Blob([data as BlobPart], { type: mimeFor(src) }));
        this.blobUrls.set(src, u);
      }
      return u;
    }
    return this.base ? new URL(src, this.base).href : null;
  }

  /** The asset's bytes (from memory, or fetched). */
  async bytes(src: string): Promise<Uint8Array> {
    const data = isRelativeAsset(src) ? this.files.get(src) : undefined;
    if (data) return data;
    const url = this.url(src);
    if (!url) throw new Error(`asset not found: ${src}`);
    const r = await fetch(url);
    if (!r.ok) throw new Error(`failed to load ${src}: ${r.status}`);
    return new Uint8Array(await r.arrayBuffer());
  }

  /** Adds (or replaces) an in-memory file. */
  add(path: string, data: Uint8Array): void {
    this.files.set(path, data);
    const old = this.blobUrls.get(path);
    if (old) URL.revokeObjectURL(old);
    this.blobUrls.delete(path);
    this.listeners.forEach((f) => f());
  }

  /** A path under assets/ that isn't taken, based on a file name. */
  freshPath(fileName: string): string {
    const clean = fileName.toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "") || "file";
    const dot = clean.lastIndexOf(".");
    const [stem, ext] = dot > 0 ? [clean.slice(0, dot), clean.slice(dot)] : [clean, ""];
    for (let n = 1; ; n++) {
      const p = `assets/${stem}${n > 1 ? `-${n}` : ""}${ext}`;
      if (!this.files.has(p)) return p;
    }
  }

  onChange(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  dispose(): void {
    this.blobUrls.forEach((u) => URL.revokeObjectURL(u));
    this.blobUrls.clear();
  }
}
