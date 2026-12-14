// Enter/exit animations as per-object draw effects. Pure functions of time.
import type { Animation, Easing, Slide, SlideObject } from "@deck/core-wasm";

/** How to draw an object at one moment of an animation. Identity = { alpha 1, dx 0, dy 0, scale 1, rotate 0, reveal 1 }. */
export interface Fx {
  /** Opacity multiplier. */
  alpha: number;
  /** Offset in slide units. */
  dx: number;
  dy: number;
  /** Scale about the object's centre. */
  scale: number;
  /** Extra rotation, degrees. */
  rotate: number;
  /** Fraction revealed left-to-right (the "draw" effect). */
  reveal: number;
}

export const IDENTITY: Fx = { alpha: 1, dx: 0, dy: 0, scale: 1, rotate: 0, reveal: 1 };

/** Mirrors crates/deck-core/src/easing.rs (checked by a test). */
export function ease(e: Easing, t: number): number {
  t = Math.min(1, Math.max(0, t));
  switch (e) {
    case "linear":
      return t;
    case "easeInQuad":
      return t * t;
    case "easeOutQuad":
      return 1 - (1 - t) * (1 - t);
    case "easeInOutQuad":
      return t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2;
    case "easeInCubic":
      return t * t * t;
    case "easeOutCubic":
      return 1 - (1 - t) ** 3;
    case "easeInOutCubic":
      return t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2;
    case "easeOutBack": {
      const c1 = 1.70158;
      const c3 = c1 + 1;
      return 1 + c3 * (t - 1) ** 3 + c1 * (t - 1) ** 2;
    }
  }
}

const RISE = 60; // slide units

/** The effect of animation type at eased progress q (0 = hidden, 1 = in place). */
function effect(type: Animation["type"], q: number, exit: boolean): Fx {
  const a = Math.min(1, Math.max(0, q));
  switch (type) {
    case "fade":
      return { ...IDENTITY, alpha: a };
    case "rise":
      // Enters from below; exits upwards.
      return { ...IDENTITY, alpha: a, dy: (exit ? -RISE : RISE) * (1 - q) };
    case "pop":
      return { ...IDENTITY, alpha: Math.min(1, a * 3), scale: 0.3 + 0.7 * q };
    case "spin":
      return { ...IDENTITY, alpha: a, scale: 0.5 + 0.5 * q, rotate: (exit ? 180 : -180) * (1 - q) + 0 }; // "+ 0" turns -0 into 0
    case "draw":
      return { ...IDENTITY, reveal: a };
  }
}

/** Seconds until the animation finishes. */
export function animationEnd(a: Animation | undefined): number {
  return a ? (a.delay ?? 0) + (a.duration ?? 0.5) : 0;
}

/** Linear progress through an animation at time t (seconds since its phase began). */
function progress(a: Animation, t: number): number {
  const d = a.duration ?? 0.5;
  return Math.min(1, Math.max(0, (t - (a.delay ?? 0)) / d));
}

/** Effect of an enter animation t seconds after the slide's entrance began. */
export function sampleEnter(a: Animation, t: number): Fx {
  return effect(a.type, ease(a.easing ?? "easeOutCubic", progress(a, t)), false);
}

/** Effect of an exit animation t seconds after the exit phase began. */
export function sampleExit(a: Animation, t: number): Fx {
  return effect(a.type, 1 - ease(a.easing ?? "easeOutCubic", progress(a, t)), true);
}

/**
 * Effect of an emphasis animation t seconds after the enter phase began.
 * Emphasis is transient: identity before it starts and after it ends.
 */
export function sampleEmphasis(a: Animation, t: number): Fx {
  const p = progress(a, t);
  if (p <= 0 || p >= 1) return IDENTITY;
  const q = ease(a.easing ?? "easeInOutQuad", p);
  const env = Math.sin(Math.PI * Math.min(1, Math.max(0, q))); // 0 → 1 → 0
  switch (a.type) {
    case "fade":
      return { ...IDENTITY, alpha: 1 - 0.7 * env };
    case "rise":
      return { ...IDENTITY, dy: -40 * env };
    case "pop":
      return { ...IDENTITY, scale: 1 + 0.18 * env };
    case "spin":
      return { ...IDENTITY, rotate: 360 * q };
    case "draw":
      // Wipe out and back in.
      return { ...IDENTITY, reveal: Math.abs(1 - 2 * q) };
  }
}

/** Two effects applied together. */
export function composeFx(a: Fx, b: Fx): Fx {
  return { alpha: a.alpha * b.alpha, dx: a.dx + b.dx, dy: a.dy + b.dy, scale: a.scale * b.scale, rotate: a.rotate + b.rotate, reveal: Math.min(a.reveal, b.reveal) };
}

/**
 * Length of a phase in seconds: the latest end among its animations. The enter
 * phase also covers emphasis animations, which play after the slide arrives.
 * `only` limits which objects' enter/exit animations count (emphasis always counts).
 */
export function phaseLength(slide: Slide, kind: "enter" | "exit", only?: (o: SlideObject) => boolean): number {
  return Math.max(
    0,
    ...slide.objects.map((o) => Math.max(!only || only(o) ? animationEnd(o[kind]) : 0, kind === "enter" ? animationEnd(o.emphasis) : 0)),
  );
}

/**
 * Effects for every animated top-level object at time t of a phase.
 * `only` limits which objects play their enter/exit (e.g. not those arriving by morph).
 */
export function phaseFx(slide: Slide, kind: "enter" | "exit", t: number, only?: (o: SlideObject) => boolean): Map<string, Fx> {
  const out = new Map<string, Fx>();
  for (const o of slide.objects) {
    const a = o[kind];
    let fx: Fx | null = null;
    if (a && (!only || only(o))) fx = kind === "enter" ? sampleEnter(a, t) : sampleExit(a, t);
    if (kind === "enter" && o.emphasis) fx = composeFx(fx ?? IDENTITY, sampleEmphasis(o.emphasis, t));
    if (fx) out.set(o.id, fx);
  }
  return out;
}
