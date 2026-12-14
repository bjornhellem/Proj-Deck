// Typed wrapper around the deck-core WASM module.
//
// Call `initCore()` once (or `initCoreSync(bytes)` in Node), then use `DeckDocument`.
import init, { initSync, DeckEngine, ease as wasmEase, resizeBox as wasmResizeBox, rotatePoint as wasmRotatePoint, angleDeg as wasmAngleDeg } from "../pkg/deck_core.js";
import type { Deck, Easing, Slide, SlideObject } from "./deck-types";
import type { Box, ChangeSet, DeckErrorInfo, Op, SnapResult } from "./ops";

export type * from "./deck-types";
export type * from "./ops";

let ready: Promise<unknown> | null = null;

/** Loads the WASM module. In a bundler (Vite) no argument is needed. */
export function initCore(wasm?: string | URL | BufferSource | Response): Promise<unknown> {
  ready ??= init(wasm === undefined ? undefined : { module_or_path: wasm });
  return ready;
}

/** Synchronous init from the .wasm bytes (Node, tests). */
export function initCoreSync(bytes: BufferSource): void {
  initSync({ module: bytes });
  ready = Promise.resolve();
}

/** A structured error from the core: invalid op, unknown id, bad value, parse error. */
export class DeckError extends Error {
  readonly code: DeckErrorInfo["code"];
  readonly opIndex?: number;
  readonly path?: string;
  constructor(info: DeckErrorInfo) {
    super(info.message + (info.path ? ` (at ${info.path})` : "") + (info.opIndex !== undefined ? ` [op ${info.opIndex}]` : ""));
    this.name = "DeckError";
    this.code = info.code;
    this.opIndex = info.opIndex;
    this.path = info.path;
  }
}

type Reply<T> = { ok: true; value: T } | { ok: false; error: DeckErrorInfo };

/** Snap mask bits: which lines of the moving box take part. */
export const SNAP_START = 1;
export const SNAP_CENTER = 2;
export const SNAP_END = 4;
export const SNAP_ALL = 7;

/**
 * A deck document held by the Rust core. All edits go through `apply`.
 * Reading methods return fresh JS objects (cheap: JSON).
 */
export class DeckDocument {
  private engine: DeckEngine;
  private slideCache = new Map<string, { rev: number; slide: Slide }>();
  private deckCache: { rev: number; deck: Deck } | null = null;

  private constructor(engine: DeckEngine) {
    this.engine = engine;
  }

  /** Parses and validates a deck.json string. Throws DeckError. */
  static load(json: string): DeckDocument {
    try {
      return new DeckDocument(DeckEngine.create(json));
    } catch (e) {
      throw new DeckError(typeof e === "string" ? JSON.parse(e) : { code: "parse", message: String(e) });
    }
  }

  /** Canonical pretty-printed deck.json. */
  toJson(): string {
    return this.engine.toJson();
  }

  get rev(): number {
    return this.engine.rev();
  }

  /** The whole deck (cached per revision; treat as read-only). */
  deck(): Deck {
    const rev = this.rev;
    if (this.deckCache?.rev !== rev) this.deckCache = { rev, deck: JSON.parse(this.engine.deckJson()) };
    return this.deckCache.deck;
  }

  /** One slide (cached per revision; treat as read-only). */
  slide(id: string): Slide | undefined {
    const rev = this.rev;
    const hit = this.slideCache.get(id);
    if (hit?.rev === rev) return hit.slide;
    const json = this.engine.slideJson(id);
    if (!json) return undefined;
    const slide = JSON.parse(json) as Slide;
    this.slideCache.set(id, { rev, slide });
    return slide;
  }

  /** Applies ops atomically. Throws DeckError and leaves the document unchanged on failure. */
  apply(ops: Op | Op[]): ChangeSet {
    const r = this.tryApply(ops);
    if (!r.ok) throw new DeckError(r.error);
    return r.value;
  }

  /** Like `apply`, but returns the error instead of throwing. */
  tryApply(ops: Op | Op[]): Reply<ChangeSet> {
    return JSON.parse(this.engine.apply(JSON.stringify(ops)));
  }

  /** Start grouping edits into one undo step (e.g. at pointer-down). */
  begin(): void {
    this.engine.begin();
  }
  /** Finish the undo step started by `begin`. */
  commit(): void {
    this.engine.commit();
  }
  /** Revert everything since `begin`. */
  cancel(): ChangeSet {
    return JSON.parse(this.engine.cancel());
  }

  undo(): ChangeSet | null {
    const r = this.engine.undo();
    return r ? JSON.parse(r) : null;
  }
  redo(): ChangeSet | null {
    const r = this.engine.redo();
    return r ? JSON.parse(r) : null;
  }
  get canUndo(): boolean {
    return this.engine.canUndo();
  }
  get canRedo(): boolean {
    return this.engine.canRedo();
  }

  /** Topmost top-level object at a slide point, or null. */
  hitTest(slide: string, x: number, y: number, tolerance = 0): string | null {
    return this.engine.hitTest(slide, x, y, tolerance) || null;
  }

  /** Top-level objects lying fully inside the rectangle spanned by two points. */
  marquee(slide: string, x0: number, y0: number, x1: number, y1: number): string[] {
    return JSON.parse(this.engine.marquee(slide, x0, y0, x1, y1));
  }

  /** Union of the rotated bounds of top-level objects, or null. */
  bounds(slide: string, ids: string[]): Box | null {
    const b = this.engine.bounds(slide, JSON.stringify(ids));
    return b.length === 4 ? { x: b[0], y: b[1], w: b[2], h: b[3] } : null;
  }

  /** Snap a proposed box to slide and object lines, ignoring `exclude`. */
  snap(slide: string, exclude: string[], box: Box, threshold: number, maskX = SNAP_ALL, maskY = SNAP_ALL): SnapResult {
    return JSON.parse(this.engine.snap(slide, JSON.stringify(exclude), box.x, box.y, box.w, box.h, maskX, maskY, threshold));
  }

  /**
   * One frame of the morph from slide `from` to slide `to` at linear progress `p` (0..1),
   * eased with `to`'s transition easing. Objects that only exist on one side fade;
   * cross-faded outgoing copies have ids ending in "~from".
   */
  morphFrame(from: string, to: string, p: number): MorphFrame | null {
    const j = this.engine.morphFrame(from, to, p);
    return j ? JSON.parse(j) : null;
  }

  /** Ids of objects on `from` that will morph into `to`. */
  morphPairs(from: string, to: string): string[] {
    return JSON.parse(this.engine.morphPairs(from, to));
  }

  /** Releases the WASM memory. */
  free(): void {
    this.engine.free();
  }
}

export interface MorphFrame {
  /** Interpolated background, #rrggbbaa. */
  background: string;
  objects: SlideObject[];
}

/** Eased progress, computed by the core (the renderer's TS easing is checked against this). */
export function ease(easing: Easing, t: number): number {
  return wasmEase(easing, t);
}

export interface ResizeOptions {
  keepAspect?: boolean;
  fromCenter?: boolean;
  minSize?: number;
}

/** New unrotated box when dragging handle (hx, hy) ∈ {-1,0,1}² of a rotated box to (px, py). */
export function resizeBox(box: Box, rotation: number, hx: number, hy: number, px: number, py: number, o: ResizeOptions = {}): Box {
  const r = wasmResizeBox(box.x, box.y, box.w, box.h, rotation, hx, hy, px, py, !!o.keepAspect, !!o.fromCenter, o.minSize ?? 1);
  return { x: r[0], y: r[1], w: r[2], h: r[3] };
}

export function rotatePoint(px: number, py: number, cx: number, cy: number, deg: number): [number, number] {
  const r = wasmRotatePoint(px, py, cx, cy, deg);
  return [r[0], r[1]];
}

/** Angle (degrees, clockwise from +x) from the centre to the point. */
export function angleDeg(cx: number, cy: number, px: number, py: number): number {
  return wasmAngleDeg(cx, cy, px, py);
}

export * from "./deckfile";
export { crc32, readZip, writeZip, type ZipEntry } from "./zip";
