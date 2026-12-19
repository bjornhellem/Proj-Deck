// Presents a deck: letterboxed canvas + DOM overlay, keyboard/click navigation,
// slide transitions (none, fade, morph) and enter/exit animations.
//
// Timeline when advancing from slide A to B:
//   1. exit phase on A (objects with `exit` animations that don't morph into B)
//   2. transition into B (B's `transition`: none | fade | morph)
//   3. enter phase on B (objects with `enter` animations; when arriving by morph,
//      only objects that are new on B — morphing objects are already in place)
// Pressing "next" while any of this runs jumps to the end of it.
//
// Tree navigation: when slides have parents, the deck is a map (cover on top, agenda under it,
// topics under that). Arrows move around the map (Down into a topic, Up back out, Left/Right
// between siblings), A returns to the agenda, and every move flies the camera across the map
// instead of swapping pictures. Space, PageDown and clicks still step through in deck order.
// A navigation overlay (navhud.ts) shows where each arrow leads, a mini-map and the agenda's
// topics; number keys fly to a topic, M cycles the overlay between auto, always and off.
import type { Surface } from "canvaskit-wasm";
import { referencedAssets, type DeckDocument, type Slide, type SlideObject } from "@deck/core-wasm";
import { DomOverlay, IDENTITY, ImageStore, SlideRenderer, ease, phaseFx, phaseLength, resolveColor, type Assets, type CanvasKit, type Fonts, type Fx } from "@deck/renderer";
import { buildTree, cameraPath, target, travelEase, travelTime, type CameraPath, type Move, type SlideTree } from "./tree";
import { NavHud } from "./navhud";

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
  /** Called when the screen is blanked or shown again (B / W keys). */
  onBlank?: (colour: "black" | "white" | null) => void;
  embedTimeout?: number;
  /**
   * "webgl" (default) or "software". Software rendering is slower but avoids
   * GPU compositing problems; WebGL falls back to software if unavailable.
   */
  renderer?: "webgl" | "software";
  /** Tree navigation: show the overlay with arrow cues, mini-map and agenda topics (default true). */
  navigationHud?: boolean;
}

type Phase =
  | { kind: "idle" }
  | { kind: "enter"; start: number; length: number; skip: Set<string> }
  | { kind: "exit"; start: number; length: number; to: number; skip: Set<string> }
  | { kind: "transition"; start: number; from: number; to: number; type: "fade" | "morph"; duration: number }
  /** Tree navigation: the camera travels across the map from one slide to another. */
  | { kind: "transition"; start: number; from: number; to: number; type: "fly"; duration: number; path: CameraPath; enter: boolean };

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
  /** When the presentation started (moving backgrounds are a function of time since then). */
  private t0 = performance.now();
  /** Visitors who asked their system for less motion get still backgrounds. */
  private still = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
  private audio: HTMLAudioElement | null = null;
  private audioSrc: string | null = null;
  private soundFor = -1;
  /** Slides shown so far: revisiting one (e.g. the agenda) shows it fully built. */
  private visited = new Set<number>();
  private treeCache: { rev: number; tree: SlideTree } | null = null;
  /** Tree navigation overlay (null when turned off in the options). */
  readonly hud: NavHud | null;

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
    this.hud = o.navigationHud === false ? null : new NavHud(container, (i) => this.flyTo(i));
    const onMouse = () => this.phase.kind === "idle" && this.hud?.poke();
    container.addEventListener("mousemove", onMouse);
    this.cleanup.push(() => container.removeEventListener("mousemove", onMouse));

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
    // Tree decks: one flight frame too (blurred shadows, links, dimmed layers).
    const tree = this.tree;
    if (tree.active && this.slides.length > 1) {
      const to = tree.agenda === this.index ? (tree.children[this.index][0] ?? 0) : tree.agenda;
      c.save();
      this.drawFlight(c, 0.5, this.index, to, cameraPath(this.camera(this.index), this.camera(to)), new Set());
      c.restore();
    }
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

  /** The slide tree; `active` is false for an ordinary, linear deck. */
  get tree(): SlideTree {
    const rev = this.o.doc.rev;
    if (this.treeCache?.rev !== rev) {
      const deck = this.o.doc.deck();
      const tree = buildTree(deck.slides, deck.size);
      // The deck can insist: classic ignores parents, tree flies around the map even without them.
      if (deck.navigation) tree.active = deck.navigation === "tree";
      this.treeCache = { rev, tree };
    }
    return this.treeCache.tree;
  }

  /** Tree navigation: move down, up, left, right, to the agenda or home. Returns false if there's nowhere to go. */
  move(m: Move): boolean {
    // Pressing again mid-flight lands first, then sets off from there.
    if (this.phase.kind !== "idle") this.finish();
    const to = target(this.tree, this.index, m);
    if (to === null) return false;
    this.travel(to, false);
    return true;
  }

  /** Goes to any slide: in a tree deck the camera flies there, otherwise it jumps. */
  flyTo(i: number): void {
    if (!this.tree.active) return this.goto(i);
    if (this.phase.kind !== "idle") this.finish();
    if (i !== this.index && i >= 0 && i < this.slides.length) this.travel(i, false);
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
    this.travel(this.index + 1, true);
  }

  /** Goes to slide `to`; with `exit`, the current slide's exit animations play first. */
  private travel(to: number, exit: boolean): void {
    const from = this.slides[this.index];
    // Objects that morph into the next slide don't play their exit animation.
    const morphs = this.usesMorph(this.index, to);
    const morphing = morphs ? new Set(this.o.doc.morphPairs(from.id, this.slides[to].id)) : new Set<string>();
    const length = exit ? phaseLength(from, "exit", (o) => !morphing.has(o.id)) : 0;
    if (length > 0) this.setPhase({ kind: "exit", start: performance.now(), length, to, skip: morphing });
    else this.startTransition(to);
  }

  /** A morph plays only between neighbours in deck order (the slide's transition is "from the previous one"). */
  private usesMorph(from: number, to: number): boolean {
    return to === from + 1 && this.slides[to].transition?.type === "morph";
  }

  /** Back one slide, shown fully built (no animation; in a tree deck the camera flies back). */
  prev(): void {
    if (this.tree.active && (this.phase.kind === "idle" || this.phase.kind === "enter")) {
      if (this.phase.kind === "enter") this.finish();
      if (this.index > 0) this.startTransition(this.index - 1, false);
      return;
    }
    this.goto(this.phase.kind === "idle" || this.phase.kind === "enter" ? this.index - 1 : this.index);
  }

  /** Jump to a slide, fully built. */
  goto(i: number): void {
    const n = Math.max(0, Math.min(this.slides.length - 1, i));
    const changed = n !== this.index;
    this.index = n;
    this.setPhase({ kind: "idle" });
    if (changed) this.o.onSlideChange?.(n);
    this.arrived();
  }

  private arrived() {
    const deck = this.o.doc.deck();
    this.hud?.arrive({ tree: this.tree, slides: deck.slides, index: this.index, visited: this.visited, size: deck.size });
  }

  dispose(): void {
    cancelAnimationFrame(this.raf);
    this.audio?.pause();
    this.audio = null;
    this.ro.disconnect();
    this.cleanup.forEach((f) => f());
    this.overlay.dispose();
    this.hud?.dispose();
    this.renderer.dispose();
    this.images.clear();
    this.surface?.delete();
    this.stage.remove();
    if (document.fullscreenElement === this.o.container) void document.exitFullscreen();
  }

  // ------------------------------------------------------------ internals

  /** Handles a key as if pressed on the presentation (used by the speaker view's window). */
  handleKey(e: KeyboardEvent): void {
    this.onKey(e);
  }

  /** The screen is blanked (B for black, W for white), e.g. to take the audience's eyes off it. */
  get blanked(): "black" | "white" | null {
    return this.blank;
  }
  private blank: "black" | "white" | null = null;
  private blankEl: HTMLDivElement | null = null;

  /** Blanks the screen black or white, or (same colour again, or null) shows the slide again. */
  setBlank(colour: "black" | "white" | null): void {
    this.blank = colour === this.blank ? null : colour;
    if (!this.blank) {
      this.blankEl?.remove();
      this.blankEl = null;
    } else {
      this.blankEl ??= Object.assign(document.createElement("div"), { className: "deck-blank" });
      Object.assign(this.blankEl.style, { position: "absolute", inset: "0", zIndex: "10", background: this.blank === "black" ? "#000" : "#fff" });
      this.o.container.appendChild(this.blankEl);
    }
    this.o.onBlank?.(this.blank);
  }

  private onKey(e: KeyboardEvent) {
    // Listening on the whole page: leave typing in the page's own fields alone.
    if ((e.target as HTMLElement | null)?.closest?.("input, textarea, select, [contenteditable]")) return;
    const k = e.key;
    // While blanked, any other key just brings the slide back (as in PowerPoint).
    if (this.blank && !["b", "B", ".", "w", "W", ","].includes(k) && !["Shift", "Control", "Alt", "Meta"].includes(k)) {
      this.setBlank(null);
      e.preventDefault();
      return;
    }
    const tree = this.tree.active;
    const moves: Record<string, Move> = { ArrowDown: "down", ArrowUp: "up", ArrowLeft: "left", ArrowRight: "right", a: "agenda", A: "agenda", Home: "home" };
    const plain = !e.metaKey && !e.ctrlKey && !e.altKey;
    // At a slide with topics under it, 1–9 fly straight to one.
    const topic = tree && plain && /^[1-9]$/.test(k) ? this.tree.children[this.index][Number(k) - 1] : undefined;
    if (topic !== undefined) this.flyTo(topic);
    else if (tree && plain && (k === "m" || k === "M") && this.hud) this.hud.cycle();
    else if (tree && moves[k] && plain) {
      // Left/Right past the last sibling carry on in deck order, so no key is ever a dead end.
      if (!this.move(moves[k])) {
        if (k === "ArrowRight") this.next();
        else if (k === "ArrowLeft") this.prev();
      }
    } else if (["ArrowRight", "ArrowDown", " ", "PageDown", "Enter", "n"].includes(k)) this.next();
    else if (["ArrowLeft", "ArrowUp", "PageUp", "Backspace", "p"].includes(k)) this.prev();
    else if (k === "Home") this.goto(0);
    else if (k === "End") this.goto(this.slides.length - 1);
    else if (k === "b" || k === "B" || k === ".") this.setBlank("black");
    else if (k === "w" || k === "W" || k === ",") this.setBlank("white");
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

  /** `enter`: play the arriving slide's enter animations (only on a first visit). */
  private startTransition(to: number, enter = true) {
    const from = this.index;
    const t = this.slides[to].transition;
    this.index = to;
    this.o.onSlideChange?.(to);
    // Linear decks replay enter animations as before; tree decks only on a first visit.
    const play = enter && !(this.tree.active && this.visited.has(to));
    this.hud?.hide();
    // In a tree deck every move flies across the map, except a morph between neighbours.
    if (this.tree.active && !this.usesMorph(from, to) && from !== to) {
      const path = cameraPath(this.camera(from), this.camera(to));
      return this.setPhase({ kind: "transition", start: performance.now(), from, to, type: "fly", duration: travelTime(path), path, enter: play });
    }
    if (!t || t.type === "none") return this.startEnter(new Set(), play);
    this.setPhase({ kind: "transition", start: performance.now(), from, to, type: t.type, duration: t.duration ?? 0.6 });
  }

  /** The camera that shows slide i full screen: its centre on the map, and the slide width. */
  private camera(i: number) {
    const { w, h } = this.o.doc.deck().size;
    const p = this.tree.pos[i];
    return { x: p.x + w / 2, y: p.y + h / 2, w };
  }

  /** Starts the enter phase; `morphed` objects arrived by morph and don't animate in. */
  private startEnter(morphed: Set<string>, play = true) {
    const slide = this.slides[this.index];
    this.visited.add(this.index);
    this.arrived();
    const length = play ? phaseLength(slide, "enter", (o) => !morphed.has(o.id)) : 0;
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
    if (this.soundFor !== this.index) this.syncSound();
    const time = this.still ? 0 : (now - this.t0) / 1000;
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
      if (p.type === "fly") {
        this.drawFlight(c, travelEase(t), p.from, p.to, p.path, p.enter ? pending : new Set(), time);
        this.overlay.update([], view);
        if (t >= 1) this.startEnter(new Set(), p.enter);
      } else if (p.type === "morph") {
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
        this.renderer.drawScene(c, deck, { key: "morph", background: f.background, objects, ambient: slide.ambient ?? from.ambient }, { media: "skip", textWidths, time });
        this.overlay.update(objects, view);
        if (t >= 1) this.startEnter(pairs);
      } else {
        const e = ease(slide.transition?.easing ?? "easeInOutCubic", t);
        const hidden = new Map<string, Fx>([...pending].map((id) => [id, { ...IDENTITY, alpha: 0 }]));
        this.renderer.drawSlide(c, deck, from, { media: "skip", time });
        const paint = new this.o.ck.Paint();
        paint.setAlphaf(e);
        c.saveLayer(paint);
        this.renderer.drawSlide(c, deck, slide, { media: "skip", fx: hidden, time });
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
      this.renderer.drawSlide(c, deck, slide, { media: "skip", fx, time });
      this.overlay.update(slide.objects, view, fx);
      if (t >= p.length) {
        if (p.kind === "exit") this.startTransition(p.to);
        else this.setPhase({ kind: "idle" });
      }
    } else {
      this.renderer.drawSlide(c, deck, slide, { media: "skip", time });
      this.overlay.update(slide.objects, view);
      // A moving background keeps drawing; a still slide costs nothing until something changes.
      animating = !!slide.ambient && !this.still;
    }
    c.restore();
    s.flush();
    this.track(this.perf.work, performance.now() - now);
    if (animating) this.invalidate();
  }

  /**
   * Starts, keeps or stops the slide's sound. The same file on consecutive slides keeps playing;
   * browsers may block sound until the first click or key press, which is fine for presenting.
   */
  private syncSound() {
    this.soundFor = this.index;
    const snd = this.slides[this.index]?.sound;
    const url = snd ? this.o.assets.url(snd.src) : null;
    if (url && url === this.audioSrc && this.audio) {
      this.audio.loop = !!snd!.loop;
      this.audio.volume = snd!.volume ?? 1;
      if (this.audio.paused && snd!.loop) void this.audio.play().catch(() => {});
      return;
    }
    this.audio?.pause();
    this.audio = null;
    this.audioSrc = url;
    if (!url || !snd) return;
    const a = new Audio(url);
    a.loop = !!snd.loop;
    a.volume = snd.volume ?? 1;
    a.preload = "auto";
    this.audio = a;
    void a.play().catch(() => {});
  }

  /**
   * One frame of travelling across the map: a dark room with every slide in its place, linked
   * parent to child, the camera pulling back as it moves and settling on the destination.
   * Slides away from the journey are dimmed; `hidden` objects wait for their enter animation.
   */
  private drawFlight(c: import("canvaskit-wasm").Canvas, s: number, from: number, to: number, path: CameraPath, hidden: Set<string>, time = 0) {
    const { ck } = this.o;
    const deck = this.o.doc.deck();
    const { w, h } = deck.size;
    const tree = this.tree;
    const cam = path.at(s);
    const k = w / cam.w; // map units → slide units on screen
    // The room: the deck's background colour, much darker.
    const [r, g, b] = resolveColor("theme.bg", deck.theme);
    c.clear(ck.Color4f(r * 0.32, g * 0.32, b * 0.32, 1));
    c.save();
    c.translate(w / 2, h / 2);
    c.scale(k, k);
    c.translate(-cam.x, -cam.y);
    // What the camera can see, with a margin, to skip slides off screen.
    const half = { x: cam.w / 2 + w, y: (cam.w * h) / w / 2 + h };
    const visible = (i: number) => Math.abs(tree.pos[i].x + w / 2 - cam.x) < half.x && Math.abs(tree.pos[i].y + h / 2 - cam.y) < half.y;

    // Links between parents and children, like an org chart.
    const line = new ck.Paint();
    line.setAntiAlias(true);
    line.setStyle(ck.PaintStyle.Stroke);
    line.setStrokeWidth(Math.max(4, 3 / k));
    const [lr, lg, lb] = resolveColor("theme.fg", deck.theme);
    line.setColor(ck.Color4f(lr, lg, lb, 0.18));
    tree.parent.forEach((p, i) => {
      if (p < 0 || (!visible(i) && !visible(p))) return;
      const a = tree.pos[p];
      const z = tree.pos[i];
      const midY = (a.y + h + z.y) / 2;
      const b = new ck.PathBuilder();
      b.moveTo(a.x + w / 2, a.y + h);
      b.cubicTo(a.x + w / 2, midY, z.x + w / 2, midY, z.x + w / 2, z.y);
      const path = b.detachAndDelete();
      c.drawPath(path, line);
      path.delete();
    });
    line.delete();

    // Slides: a soft shadow, then the slide clipped to its frame.
    const shadow = new ck.Paint();
    shadow.setColor(ck.Color4f(0, 0, 0, 0.45));
    const blur = ck.MaskFilter.MakeBlur(ck.BlurStyle.Normal, 40, false);
    shadow.setMaskFilter(blur);
    const dim = new ck.Paint();
    // A faint frame keeps dark slides apart from the dark room.
    const frame = new ck.Paint();
    frame.setAntiAlias(true);
    frame.setStyle(ck.PaintStyle.Stroke);
    frame.setStrokeWidth(Math.max(3, 2 / k));
    frame.setColor(ck.Color4f(lr, lg, lb, 0.12));
    this.slides.forEach((slide, i) => {
      if (!visible(i)) return;
      c.save();
      c.translate(tree.pos[i].x, tree.pos[i].y);
      c.drawRect(ck.LTRBRect(0, 24, w, h + 24), shadow);
      c.clipRect(ck.LTRBRect(0, 0, w, h), ck.ClipOp.Intersect, true);
      // The two ends of the journey are bright; the rest of the room is dimmed.
      const focus = i === to ? Math.max(0.55, s) : i === from ? Math.max(0.55, 1 - s) : 0.55;
      const fx = i === to && hidden.size ? new Map<string, Fx>([...hidden].map((id) => [id, { ...IDENTITY, alpha: 0 }])) : undefined;
      if (focus < 1) {
        dim.setAlphaf(focus);
        c.saveLayer(dim);
      }
      this.renderer.drawSlide(c, deck, slide, { media: "poster", fx, time });
      if (focus < 1) c.restore();
      c.drawRect(ck.LTRBRect(0, 0, w, h), frame);
      c.restore();
    });
    frame.delete();
    shadow.delete();
    blur.delete();
    dim.delete();
    c.restore();
  }

  private track(a: number[], v: number) {
    a.push(v);
    if (a.length > 600) a.shift();
  }
}
