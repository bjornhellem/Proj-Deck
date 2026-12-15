// Editor state that lives outside React.
//
// Two notification channels:
// - `onInvalidate`: the canvas must redraw (fires on every edit, including each drag frame).
// - `subscribe`/`version`: React panels re-render (fires on commits, selection and slide changes).
// Keeping React out of the per-frame path is what keeps drags at 60 fps.
import { DeckDocument, DeckError, type ChangeSet, type Guide, type Op, type Slide, type SlideObject } from "@deck/core-wasm";
import { Assets, ImageStore, type CanvasKit } from "@deck/renderer";
import { TextEditSession } from "./text/session";

export interface View {
  /** CSS px per slide unit. */
  scale: number;
  /** Slide origin in CSS px. */
  ox: number;
  oy: number;
}

export interface Overlay {
  guides: Guide[];
  marquee: { x0: number; y0: number; x1: number; y1: number } | null;
}

export class EditorStore {
  doc: DeckDocument;
  slideId: string;
  selection: string[] = [];
  view: View = { scale: 1, ox: 0, oy: 0 };
  /** Whether the view follows the window size ("zoom to fit"). */
  fit = true;
  overlay: Overlay = { guides: [], marquee: null };
  fileName = "deck.json";
  fileHandle: FileSystemFileHandle | null = null;
  savedRev = 0;
  error: string | null = null;
  /** Short informational message (e.g. "Updated from disk"). */
  notice: string | null = null;
  /** A newer version of the file arrived while there were unsaved local changes. */
  conflict: { apply: () => void } | null = null;
  /** Watches the file for changes made elsewhere (see live.ts). */
  live: import("./live").LiveHandle | null = null;
  /** Asset files (from a .deck, or inserted) and where to find the rest. */
  assets: Assets;
  /** Decoded images, shared by the canvas and thumbnails. */
  images: ImageStore;
  /** True while the presenter is open (the editor ignores keys). */
  presenting = false;
  /** Show which objects morph into the next slide (and where they go). */
  showMorphs = true;
  /** The open rich-text editing session, if any. */
  textSession: TextEditSession | null = null;
  /** Element the canvas lives in (the text editor is placed inside it). */
  canvasHost: HTMLElement | null = null;
  /** Slides whose thumbnails are stale. */
  staleThumbs = new Set<string>();
  /** Recent per-frame work times in ms, for the perf check. */
  perf = { apply: [] as number[], render: [] as number[] };

  version = 0;
  private listeners = new Set<() => void>();
  private invalidators = new Set<() => void>();
  private errorTimer: ReturnType<typeof setTimeout> | undefined;
  private noticeTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(doc: DeckDocument, fileName: string, ck: CanvasKit, assets: Assets = new Assets()) {
    this.doc = doc;
    this.assets = assets;
    this.images = new ImageStore(ck, assets, () => {
      // A newly decoded image changes how slides look.
      this.markAllThumbs();
      this.invalidate();
      this.emit();
    });
    this.slideId = doc.deck().slides[0].id;
    this.fileName = fileName;
    this.markAllThumbs();
  }

  // ----- subscriptions

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };
  getVersion = (): number => this.version;

  /** Tell React panels something changed. */
  emit(): void {
    this.version++;
    this.listeners.forEach((fn) => fn());
  }

  onInvalidate(fn: () => void): () => void {
    this.invalidators.add(fn);
    return () => this.invalidators.delete(fn);
  }

  /** Ask the canvas to redraw on the next frame. */
  invalidate(): void {
    this.invalidators.forEach((fn) => fn());
  }

  // ----- reading

  get slide(): Slide {
    return this.doc.slide(this.slideId)!;
  }

  get dirty(): boolean {
    return this.doc.rev !== this.savedRev;
  }

  object(id: string): SlideObject | undefined {
    return this.slide.objects.find((o) => o.id === id);
  }

  /** The next slide if it arrives by morph, with the ids that morph into it. */
  get morphTarget(): { slide: Slide; index: number; ids: string[] } | null {
    const slides = this.doc.deck().slides;
    const i = slides.findIndex((s) => s.id === this.slideId);
    const next = slides[i + 1];
    if (!next || next.transition?.type !== "morph") return null;
    return { slide: next, index: i + 1, ids: this.doc.morphPairs(this.slideId, next.id) };
  }

  get selectedObjects(): SlideObject[] {
    return this.selection.map((id) => this.object(id)).filter((o): o is SlideObject => !!o);
  }

  // ----- editing

  /**
   * Applies ops. Errors are shown to the user and leave the document unchanged.
   * Pass `emit: false` during drags (the canvas still redraws).
   */
  apply(ops: Op | Op[], { emit = true } = {}): ChangeSet | null {
    const r = this.doc.tryApply(ops);
    if (!r.ok) {
      this.showError(new DeckError(r.error).message);
      return null;
    }
    this.afterChange(r.value, emit);
    return r.value;
  }

  begin(): void {
    this.doc.begin();
  }

  commit(): void {
    this.doc.commit();
    this.emit();
  }

  cancel(): void {
    this.afterChange(this.doc.cancel(), true);
  }

  /** Starts editing a text object in place. */
  startTextEdit(id: string, opts: { selectAll?: boolean } = {}): void {
    if (this.textSession?.id === id) return;
    this.endTextEdit();
    const o = this.object(id);
    if (!o || o.type !== "text" || o.locked || !this.canvasHost) return;
    this.selection = [id];
    this.textSession = new TextEditSession(this, this.canvasHost, id, opts);
    this.invalidate();
    this.emit();
  }

  /** Ends text editing (one undo step for the whole session). */
  endTextEdit(): void {
    const s = this.textSession;
    if (!s) return;
    this.textSession = null;
    s.end();
    this.invalidate();
    this.emit();
  }

  undo(): void {
    this.endTextEdit();
    const cs = this.doc.undo();
    if (cs) this.afterChange(cs, true);
  }

  redo(): void {
    this.endTextEdit();
    const cs = this.doc.redo();
    if (cs) this.afterChange(cs, true);
  }

  private afterChange(cs: ChangeSet, emit: boolean) {
    if (cs.theme || cs.structure) this.markAllThumbs();
    cs.slides.forEach((s) => this.staleThumbs.add(s));
    this.repairSelection();
    this.invalidate();
    if (emit) this.emit();
  }

  /** After undo/delete the current slide or selected objects may be gone. */
  private repairSelection() {
    const deck = this.doc.deck();
    if (!deck.slides.some((s) => s.id === this.slideId)) this.slideId = deck.slides[0].id;
    const ids = new Set(this.slide.objects.map((o) => o.id));
    if (this.selection.some((id) => !ids.has(id))) this.selection = this.selection.filter((id) => ids.has(id));
  }

  /** Replaces the whole document (open file). */
  load(doc: DeckDocument, fileName: string, handle: FileSystemFileHandle | null = null, assets: Assets = new Assets()): void {
    this.live?.stop();
    this.live = null;
    this.conflict = null;
    this.endTextEdit();
    this.doc.free();
    this.doc = doc;
    this.assets.dispose();
    this.assets = assets;
    this.images.clear();
    this.images.assets = assets;
    this.fileName = fileName;
    this.fileHandle = handle;
    this.savedRev = doc.rev;
    this.slideId = doc.deck().slides[0].id;
    this.selection = [];
    this.fit = true;
    this.markAllThumbs();
    this.invalidate();
    this.emit();
  }

  /**
   * Swaps in a newer version of the same file (live reload), keeping the
   * current slide, selection and view where they still exist. Undo history
   * restarts from the new version.
   */
  replaceFromDisk(doc: DeckDocument, assets: Assets): void {
    this.endTextEdit();
    const slideId = this.slideId;
    this.doc.free();
    this.doc = doc;
    this.assets.dispose();
    this.assets = assets;
    this.images.clear();
    this.images.assets = assets;
    this.savedRev = doc.rev;
    this.conflict = null;
    const slides = doc.deck().slides;
    if (slides.some((s) => s.id === slideId)) this.slideId = slideId;
    this.repairSelection();
    this.markAllThumbs();
    this.invalidate();
    this.showNotice("Updated from disk");
  }

  showNotice(message: string): void {
    this.notice = message;
    clearTimeout(this.noticeTimer);
    this.noticeTimer = setTimeout(() => {
      this.notice = null;
      this.emit();
    }, 2500);
    this.emit();
  }

  markSaved(): void {
    this.savedRev = this.doc.rev;
    this.emit();
  }

  private markAllThumbs() {
    this.doc.deck().slides.forEach((s) => this.staleThumbs.add(s.id));
  }

  // ----- selection & navigation

  select(ids: string[]): void {
    if (this.textSession && !(ids.length === 1 && ids[0] === this.textSession.id)) this.endTextEdit();
    this.selection = ids;
    this.invalidate();
    this.emit();
  }

  setSlide(id: string): void {
    if (id === this.slideId) return;
    this.endTextEdit();
    this.slideId = id;
    this.selection = [];
    this.invalidate();
    this.emit();
  }

  setOverlay(o: Partial<Overlay>): void {
    this.overlay = { ...this.overlay, ...o };
    this.invalidate();
  }

  setView(v: View, fit = false): void {
    this.view = v;
    this.fit = fit;
    this.invalidate();
    this.emit();
  }

  showError(message: string): void {
    this.error = message;
    clearTimeout(this.errorTimer);
    this.errorTimer = setTimeout(() => {
      this.error = null;
      this.emit();
    }, 4000);
    this.emit();
  }

  /** An id not used on any slide, so new objects never morph by accident. */
  freshId(base: string, alsoTaken: Set<string> = new Set()): string {
    const used = new Set<string>();
    const walk = (objs: SlideObject[]) =>
      objs.forEach((o) => {
        used.add(o.id);
        if (o.type === "group") walk(o.children);
      });
    this.doc.deck().slides.forEach((s) => walk(s.objects));
    for (let n = 1; ; n++) if (!used.has(`${base}-${n}`) && !alsoTaken.has(`${base}-${n}`)) return `${base}-${n}`;
  }

  freshSlideId(): string {
    const used = new Set(this.doc.deck().slides.map((s) => s.id));
    for (let n = used.size + 1; ; n++) if (!used.has(`s${n}`)) return `s${n}`;
  }

  recordFrame(kind: "apply" | "render", ms: number): void {
    const a = this.perf[kind];
    a.push(ms);
    if (a.length > 600) a.shift();
  }
}
