// A deck file on disk, opened for an agent: read it, apply ops (saved
// immediately), undo, render slides to PNG, add assets. Picks up external
// changes (e.g. the editor saving the same file) before every request.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, extname, join, resolve } from "node:path";
import {
  DeckDocument,
  DeckError,
  isRelativeAsset,
  packDeck,
  readDeckBytes,
  referencedAssets,
  type ChangeSet,
  type Deck,
  type Op,
  type Slide,
  type SlideObject,
} from "@deck/core-wasm";
import { Assets, ImageStore, SlideRenderer } from "@deck/renderer";
import { loadNodeRuntime } from "./runtime";

/** A starting point for new decks. */
export function blankDeck(): Deck {
  return {
    format: "deck/0.1",
    size: { w: 1600, h: 900 },
    theme: {
      colors: { bg: "#06222e", fg: "#dff1f7", accent: "#ff2e7e", muted: "#3b6b7a", sun: "#ffc23d" },
      fonts: { heading: "Space Grotesk", body: "Inter" },
    },
    slides: [{ id: "s1", objects: [] }],
  };
}

const hash = (b: Uint8Array | string) => createHash("sha256").update(b).digest("hex");

export class DeckSession {
  doc!: DeckDocument;
  /** Asset bytes by deck path. For a bare deck.json they are read from (and written next to) the file. */
  assets = new Map<string, Uint8Array>();
  /** Increments whenever the file content changes (our saves or external edits). */
  rev = 0;
  private lastHash = "";
  private listeners = new Set<(rev: number) => void>();

  private constructor(readonly path: string) {}

  get kind(): "deck" | "json" {
    return extname(this.path).toLowerCase() === ".deck" ? "deck" : "json";
  }

  /** Opens a .deck or deck.json; creates a blank deck if the file doesn't exist. */
  static async open(path: string): Promise<DeckSession> {
    await loadNodeRuntime();
    const s = new DeckSession(resolve(path));
    if (existsSync(s.path)) await s.load();
    else {
      s.doc = DeckDocument.load(JSON.stringify(blankDeck()));
      await s.save();
    }
    return s;
  }

  private async load(): Promise<void> {
    const bytes = readFileSync(this.path);
    const pkg = await readDeckBytes(new Uint8Array(bytes));
    const doc = DeckDocument.load(pkg.json);
    const assets = new Map(pkg.assets);
    if (this.kind === "json") {
      // Assets of a bare deck.json live next to it.
      for (const p of referencedAssets(doc.deck())) {
        const f = join(dirname(this.path), p);
        if (existsSync(f)) assets.set(p, new Uint8Array(readFileSync(f)));
      }
    }
    this.doc?.free();
    this.doc = doc;
    this.assets = assets;
    this.lastHash = hash(bytes);
    this.rev++;
    this.emit();
  }

  /** Reloads if someone else changed the file since we last read or wrote it. */
  async refresh(): Promise<boolean> {
    if (!existsSync(this.path)) return false;
    const bytes = readFileSync(this.path);
    if (hash(bytes) === this.lastHash) return false;
    try {
      await this.load();
      return true;
    } catch {
      return false; // half-written or invalid: keep what we have
    }
  }

  /** The file's current bytes (what the editor loads). */
  fileBytes(): Uint8Array {
    return new Uint8Array(readFileSync(this.path));
  }

  mtime(): number {
    return statSync(this.path).mtimeMs;
  }

  /** Writes the deck (atomically: temp file + rename). */
  async save(): Promise<void> {
    const json = this.doc.toJson();
    const data = this.kind === "deck" ? await packDeck(json, this.assets) : new TextEncoder().encode(json);
    mkdirSync(dirname(this.path), { recursive: true });
    const tmp = `${this.path}.${process.pid}.tmp`;
    writeFileSync(tmp, data);
    renameSync(tmp, this.path);
    this.lastHash = hash(data);
    this.rev++;
    this.emit();
  }

  /** Applies a batch atomically and saves. Throws DeckError (document unchanged). */
  async apply(ops: Op[]): Promise<ChangeSet> {
    await this.refresh();
    const cs = this.doc.apply(ops);
    await this.save();
    return cs;
  }

  async undo(): Promise<boolean> {
    if (!this.doc.canUndo) return false;
    this.doc.undo();
    await this.save();
    return true;
  }

  /** Resolves a slide by id, or by 1-based number. */
  slide(ref: string | number): Slide {
    const slides = this.doc.deck().slides;
    const s = typeof ref === "number" || /^\d+$/.test(ref) ? slides[Number(ref) - 1] : slides.find((x) => x.id === ref);
    if (!s) throw new DeckError({ code: "notFound", message: `slide ${JSON.stringify(ref)} not found; slides are ${slides.map((x, i) => `${i + 1}:${x.id}`).join(", ")}` });
    return s;
  }

  /** Compact one-line-per-object summary of a slide, for an agent to orient itself. */
  listObjects(ref: string | number): object[] {
    const slide = this.slide(ref);
    const walk = (objs: SlideObject[], depth: number): object[] =>
      objs.flatMap((o) => {
        const r = (v: number) => Math.round(v * 100) / 100;
        const row: Record<string, unknown> = { id: o.id, type: o.type, box: [r(o.x), r(o.y), r(o.w), r(o.h)] };
        if (depth) row.inGroup = true;
        if (o.rotation) row.rotation = o.rotation;
        if ((o.opacity ?? 1) !== 1) row.opacity = o.opacity;
        if (o.hidden) row.hidden = true;
        if ("fill" in o && o.fill) row.fill = o.fill;
        if (o.type === "text") row.text = o.text.map((p) => p.runs.map((x) => x.text).join("")).join("\n");
        if (o.type === "image" || o.type === "video") row.src = o.src;
        if (o.type === "embed") row.url = o.url;
        const anims = (["enter", "emphasis", "exit"] as const).filter((k) => o[k]).map((k) => `${k}:${o[k]!.type}`);
        if (anims.length) row.animations = anims.join(",");
        return [row, ...(o.type === "group" ? walk(o.children, depth + 1) : [])];
      });
    return walk(slide.objects, 0);
  }

  /** Copies a local file into the deck's assets and returns its deck path (e.g. "assets/photo.jpg"). */
  addAsset(source: string, name?: string): string {
    const data = new Uint8Array(readFileSync(source));
    const a = new Assets(this.assets);
    const path = a.freshPath(name ?? basename(source));
    this.assets.set(path, data);
    if (this.kind === "json") {
      const f = join(dirname(this.path), path);
      mkdirSync(dirname(f), { recursive: true });
      writeFileSync(f, data);
    }
    return path;
  }

  /**
   * Renders a slide to PNG. Video posters and embed fallback images stand in
   * for live media. `scale` 0.5 of a 1600×900 deck gives 800×450.
   */
  async renderPng(ref: string | number, scale = 0.5): Promise<Uint8Array> {
    const { ck, fonts } = await loadNodeRuntime();
    const slide = this.slide(ref);
    const deck = this.doc.deck();
    const w = Math.max(1, Math.round(deck.size.w * scale));
    const h = Math.max(1, Math.round(deck.size.h * scale));
    const images = new ImageStore(ck, new Assets(this.assets));
    // Load every image the slide shows before drawing.
    const srcs = referencedAssets({ ...deck, slides: [slide] }, false).filter((p) => !isRelativeAsset(p) || this.assets.has(p));
    await Promise.all(srcs.map((p) => images.whenLoaded(p)));
    const renderer = new SlideRenderer(ck, fonts, images);
    const surface = ck.MakeSurface(w, h)!;
    try {
      const c = surface.getCanvas();
      c.scale(w / deck.size.w, h / deck.size.h);
      renderer.drawSlide(c, deck, slide, { media: "poster" });
      surface.flush();
      const img = surface.makeImageSnapshot();
      const png = img.encodeToBytes();
      img.delete();
      if (!png) throw new Error("PNG encoding failed");
      return png;
    } finally {
      renderer.dispose();
      images.clear();
      surface.delete();
    }
  }

  onChange(fn: (rev: number) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit() {
    this.listeners.forEach((f) => f(this.rev));
  }
}
