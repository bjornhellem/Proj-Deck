// Presents a deck: letterboxed canvas + DOM overlay, keyboard/click navigation,
// slide transitions (none, fade, morph) and enter/exit animations.
//
// Timeline when advancing from slide A to B:
//   1. exit phase on A (objects with `exit` animations that don't morph into B)
//   2. transition into B (B's `transition`: none | fade | morph)
//   3. enter phase on B (objects with `enter` animations; when arriving by morph,
//      only objects that are new on B — morphing objects are already in place)
// Pressing "next" while any of this runs jumps to the end of it.
import type { Surface } from "canvaskit-wasm";
import { referencedAssets, type DeckDocument, type Slide, type SlideObject } from "@deck/core-wasm";
import { DomOverlay, IDENTITY, ImageStore, SlideRenderer, ease, phaseFx, phaseLength, type Assets, type CanvasKit, type Fonts, type Fx } from "@deck/renderer";

export interface PresentationOptions {
  ck: CanvasKit;
  fonts: Fonts;
  doc: DeckDocument;
  assets: Assets;
  /** Element to fill. It gets a black background and letterboxed slide. */
  container: HTMLElement;
  /** Slide index to start at. */
  start?: number;
  /** Where keyboard events are listened for (default: the container, which is made focusable). */
  keyTarget?: HTMLElement | Window;
  /** Called on Escape or when fullscreen is left. */
  onExit?: () => void;
  onSlideChange?: (index: number) => void;
  embedTimeout?: number;
  /**
   * "webgl" (default) or "software". Software rendering is slower but avoids
   * GPU compositing problems; WebGL falls back to software if unavailable.
   */
  renderer?: "webgl" | "software";
}

type Phase =
  | { kind: "idle" }
  | { kind: "enter"; start: number; length: number; skip: Set<string> }
  | { kind: "exit"; start: number; length: number; to: number; skip: Set<string> }
  | { kind: "transition"; start: number; from: number; to: number; type: "fade" | "morph"; duration: number };

export interface PresentationState {
  index: number;
  count: number;
  phase: Phase["kind"];
  /** 0..1 through the current phase. */
  progress: number;
}

export class Presentation {
  index: number;
  private phase: Phase = { kind: "idle" };
  private stage: HTMLDivElement;
  private canvas: HTMLCanvasElement;
  private surface: Surface | null = null;
  private renderer: SlideRenderer;
  private images: ImageStore;
  private overlay: DomOverlay;
  private raf = 0;
  private view = { scale: 1, w: 0, h: 0, dpr: 1 };
  private ro: ResizeObserver;
  private cleanup: (() => void)[] = [];
  /** Test hook: the last frame's morph objects. */
  lastFrame: SlideObject[] = [];
  /** Recent frame work times (ms) and intervals between animation frames (ms). */
  perf = { work: [] as number[], interval: [] as number[] };
  private lastFrameAt = 0;

  constructor(private o: PresentationOptions) {
    const { ck, container } = o;
    this.index = Math.max(0, Math.min(o.start ?? 0, this.slides.length - 1));
    container.classList.add("deck-presentation");
    // Needs to be a positioning context; keep any positioning the page gave it.
    if (getComputedStyle(container).position === "static") container.style.position = "relative";
    Object.assign(container.style, { background: "#000", overflow: "hidden", outline: "none" });

    this.stage = document.createElement("div");
    Object.assign(this.stage.style, { position: "absolute", overflow: "hidden" });
    this.canvas = document.createElement("canvas");
    Object.assign(this.canvas.style, { position: "absolute", inset: "0", width: "100%", height: "100%", display: "block" });
    this.stage.appendChild(this.canvas);
    container.appendChild(this.stage);

    this.images = new ImageStore(ck, o.assets, () => this.invalidate());
    this.renderer = new SlideRenderer(ck, o.fonts, this.images);
    this.overlay = new DomOverlay(this.stage, { assets: o.assets, live: true, embedTimeout: o.embedTimeout });

    this.ro = new ResizeObserver(() => this.layout());
    this.ro.observe(container);

    const keyTarget = o.keyTarget ?? container;
    if (keyTarget === container && container.tabIndex < 0) container.tabIndex = 0;
    const onKey = (e: Event) => this.onKey(e as KeyboardEvent);
    keyTarget.addEventListener("keydown", onKey);
    this.cleanup.push(() => keyTarget.removeEventListener("keydown", onKey));
    const onClick = (e: MouseEvent) => {
      // Clicks on live media (video controls, iframes, links) don't advance.
      if ((e.target as HTMLElement).closest("video, iframe, a, button")) return;
      this.next();
    };
    container.addEventListener("click", onClick);
    this.cleanup.push(() => container.removeEventListener("click", onClick));
    const onFs = () => {
      if (!document.fullscreenElement && this.wasFullscreen) {
        this.wasFullscreen = false;
        o.onExit?.();
      }
    };
    document.addEventListener("fullscreenchange", onFs);
    this.cleanup.push(() => document.removeEventListener("fullscreenchange", onFs));

    this.layout();
    this.startEnter(new Set());
    // Warm up again once every image is decoded (image shaders differ).
    const images = referencedAssets(o.doc.deck(), false).filter((src) => /\.(png|jpe?g|gif|webp|avif|svg)$/i.test(src));
    void Promise.all(images.map((src) => this.images.whenLoaded(src))).then(() => {
      this.warm = false;
      this.invalidate();
    });
  }

  private warm = false;

  /**
   * Skia compiles GPU shaders the first time it meets a kind of drawing, which
   * would make the first transition stutter. Draw every slide, and the midpoint
   * of every transition, once up front (the real frame then overwrites it).
   */
  private warmUp(c: import("canvaskit-wasm").Canvas) {
    const deck = this.o.doc.deck();
    const paint = new this.o.ck.Paint();
    paint.setAlphaf(0.5);
    this.slides.forEach((slide, i) => {
      c.saveLayer(paint);
      this.renderer.drawSlide(c, deck, slide, { media: "skip" });
      c.restore();
      const prev = this.slides[i - 1];
      if (prev && slide.transition?.type === "morph") {
        const f = this.o.doc.morphFrame(prev.id, slide.id, 0.5);
        if (f) this.renderer.drawScene(c, deck, { key: "morph", background: f.background, objects: f.objects }, { media: "skip" });
      }
    });
    paint.delete();
    this.warm = true;
  }

  private wasFullscreen = false;

  /** Enters fullscreen (call from a user gesture). */
  async enterFullscreen(): Promise<void> {
    try {
      await this.o.container.requestFullscreen();
      this.wasFullscreen = true;
    } catch {
      // Not allowed (e.g. inside a sandboxed iframe): keep presenting in place.
    }
  }

  get slides(): Slide[] {
    return this.o.doc.deck().slides;
  }

  state(): PresentationState {
    const now = performance.now();
    const p = this.phase;
    const progress =
      p.kind === "idle" ? 1 : p.kind === "transition" ? (now - p.start) / 1000 / p.duration : p.length > 0 ? (now - p.start) / 1000 / p.length : 1;
    return { index: this.index, count: this.slides.length, phase: p.kind, progress: Math.min(1, progress) };
  }

  /** Advance: finish whatever is animating, otherwise go to the next slide. */
  next(): void {
    if (this.phase.kind !== "idle") return this.finish();
    if (this.index >= this.slides.length - 1) return;
    const to = this.index + 1;
    const from = this.slides[this.index];
    // Objects that morph into the next slide don't play their exit animation.
    const morphing = this.slides[to].transition?.type === "morph" ? new Set(this.o.doc.morphPairs(from.id, this.slides[to].id)) : new Set<string>();
    const length = phaseLength(from, "exit", (o) => !morphing.has(o.id));
    if (length > 0) this.setPhase({ kind: "exit", start: performance.now(), length, to, skip: morphing });
    else this.startTransition(to);
  }

  /** Back one slide, shown fully built (no animation). */
  prev(): void {
    this.goto(this.phase.kind === "idle" || this.phase.kind === "enter" ? this.index - 1 : this.index);
  }

  /** Jump to a slide, fully built. */
  goto(i: number): void {
    const n = Math.max(0, Math.min(this.slides.length - 1, i));
    const changed = n !== this.index;
    this.index = n;
    this.setPhase({ kind: "idle" });
    if (changed) this.o.onSlideChange?.(n);
  }

  dispose(): void {
    cancelAnimationFrame(this.raf);
    this.ro.disconnect();
    this.cleanup.forEach((f) => f());
    this.overlay.dispose();
    this.renderer.dispose();
    this.images.clear();
    this.surface?.delete();
    this.stage.remove();
    if (document.fullscreenElement === this.o.container) void document.exitFullscreen();
  }

  // ------------------------------------------------------------ internals

  private onKey(e: KeyboardEvent) {
    const k = e.key;
    if (["ArrowRight", "ArrowDown", " ", "PageDown", "Enter", "n"].includes(k)) this.next();
    else if (["ArrowLeft", "ArrowUp", "PageUp", "Backspace", "p"].includes(k)) this.prev();
    else if (k === "Home") this.goto(0);
    else if (k === "End") this.goto(this.slides.length - 1);
    else if (k === "Escape") this.o.onExit?.();
    else return;
    e.preventDefault();
    e.stopPropagation();
  }

  private finish() {
    const p = this.phase;
    if (p.kind === "exit" || p.kind === "transition") {
      this.index = p.to;
      this.o.onSlideChange?.(p.to);
    }
    this.setPhase({ kind: "idle" });
  }

  private startTransition(to: number) {
    const from = this.index;
    const t = this.slides[to].transition;
    this.index = to;
    this.o.onSlideChange?.(to);
    if (!t || t.type === "none") return this.startEnter(new Set());
    this.setPhase({ kind: "transition", start: performance.now(), from, to, type: t.type, duration: t.duration ?? 0.6 });
  }

  /** Starts the enter phase; `morphed` objects arrived by morph and don't animate in. */
  private startEnter(morphed: Set<string>) {
    const slide = this.slides[this.index];
    const length = phaseLength(slide, "enter", (o) => !morphed.has(o.id));
    this.setPhase(length > 0 ? { kind: "enter", start: performance.now(), length, skip: morphed } : { kind: "idle" });
  }

  private setPhase(p: Phase) {
    this.phase = p;
    this.invalidate();
  }

  private invalidate() {
    if (!this.raf) this.raf = requestAnimationFrame(() => this.frame());
  }

  private layout() {
    const { container, ck } = this.o;
    const { w, h } = this.o.doc.deck().size;
    const r = container.getBoundingClientRect();
    const scale = Math.max(0.01, Math.min(r.width / w, r.height / h));
    const sw = w * scale;
    const sh = h * scale;
    Object.assign(this.stage.style, { left: `${(r.width - sw) / 2}px`, top: `${(r.height - sh) / 2}px`, width: `${sw}px`, height: `${sh}px` });
    const dpr = window.devicePixelRatio || 1;
    this.view = { scale, w: sw, h: sh, dpr };
    this.canvas.width = Math.max(1, Math.round(sw * dpr));
    this.canvas.height = Math.max(1, Math.round(sh * dpr));
    this.surface?.delete();
    this.surface = (this.o.renderer !== "software" && ck.MakeWebGLCanvasSurface(this.canvas)) || ck.MakeSWCanvasSurface(this.canvas);
    this.invalidate();
  }

  private frame() {
    this.raf = 0;
    const s = this.surface;
    if (!s) return;
    if (!this.warm) {
      // Shader warm-up can take a while on slow GPUs; don't let it eat into the
      // running animation: shift the phase's start by the time it took.
      const t0 = performance.now();
      const c = s.getCanvas();
      c.save();
      c.scale(this.view.dpr * this.view.scale, this.view.dpr * this.view.scale);
      this.warmUp(c);
      c.restore();
      s.flush();
      const spent = performance.now() - t0;
      if ("start" in this.phase) this.phase.start += spent;
    }
    const now = performance.now();
    if (this.phase.kind !== "idle" && this.lastFrameAt) {
      const gap = now - this.lastFrameAt;
      this.track(this.perf.interval, gap);
      // A long stall (e.g. the GPU compiling shaders) shouldn't make the animation
      // jump ahead: pause its clock for the stall instead.
      if (gap > 100 && "start" in this.phase) this.phase.start += gap - 1000 / 60;
    }
    this.lastFrameAt = this.phase.kind === "idle" ? 0 : now;
    const deck = this.o.doc.deck();
    const slide = this.slides[this.index];
    const c = s.getCanvas();
    const view = { scale: this.view.scale, ox: 0, oy: 0 };
    c.save();
    c.scale(this.view.dpr * this.view.scale, this.view.dpr * this.view.scale);
    let animating = true;
    const p = this.phase;

    if (p.kind === "transition") {
      const t = Math.min(1, (now - p.start) / 1000 / p.duration);
      const from = this.slides[p.from];
      // Objects that will play an enter animation stay hidden until the enter phase.
      const pending = new Set(slide.objects.filter((o) => o.enter).map((o) => o.id));
      if (p.type === "morph") {
        const pairs = new Set(this.o.doc.morphPairs(from.id, slide.id));
        const f = this.o.doc.morphFrame(from.id, slide.id, t)!;
        const objects = f.objects.filter((o) => pairs.has(o.id.replace(/~from$/, "")) || !pending.has(o.id) || from.objects.some((a) => a.id === o.id));
        this.lastFrame = objects;
        // Text keeps the layout of the slide it belongs to and scales with its box.
        const textWidths = new Map<string, number>();
        for (const o of objects) {
          if (o.type !== "text") continue;
          const outgoing = o.id.endsWith("~from") || !slide.objects.some((b) => b.id === o.id);
          const src = (outgoing ? from : slide).objects.find((x) => x.id === o.id.replace(/~from$/, ""));
          if (src) textWidths.set(o.id, src.w);
        }
        this.renderer.drawScene(c, deck, { key: "morph", background: f.background, objects }, { media: "skip", textWidths });
        this.overlay.update(objects, view);
        if (t >= 1) this.startEnter(pairs);
      } else {
        const e = ease(slide.transition?.easing ?? "easeInOutCubic", t);
        const hidden = new Map<string, Fx>([...pending].map((id) => [id, { ...IDENTITY, alpha: 0 }]));
        this.renderer.drawSlide(c, deck, from, { media: "skip" });
        const paint = new this.o.ck.Paint();
        paint.setAlphaf(e);
        c.saveLayer(paint);
        this.renderer.drawSlide(c, deck, slide, { media: "skip", fx: hidden });
        c.restore();
        paint.delete();
        // Media on the incoming slide fades in with it.
        const mediaFx = new Map<string, Fx>(slide.objects.map((o) => [o.id, { ...IDENTITY, alpha: pending.has(o.id) ? 0 : e }]));
        this.overlay.update(slide.objects, view, mediaFx);
        if (t >= 1) this.startEnter(new Set());
      }
    } else if (p.kind === "enter" || p.kind === "exit") {
      const t = (now - p.start) / 1000;
      const only = (o: SlideObject) => !p.skip.has(o.id);
      const fx = phaseFx(slide, p.kind, t, only);
      this.renderer.drawSlide(c, deck, slide, { media: "skip", fx });
      this.overlay.update(slide.objects, view, fx);
      if (t >= p.length) {
        if (p.kind === "exit") this.startTransition(p.to);
        else this.setPhase({ kind: "idle" });
      }
    } else {
      this.renderer.drawSlide(c, deck, slide, { media: "skip" });
      this.overlay.update(slide.objects, view);
      animating = false;
    }
    c.restore();
    s.flush();
    this.track(this.perf.work, performance.now() - now);
    if (animating) this.invalidate();
  }

  private track(a: number[], v: number) {
    a.push(v);
    if (a.length > 600) a.shift();
  }
}
