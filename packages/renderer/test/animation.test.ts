import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import { ease as coreEase, initCoreSync, type Easing } from "@deck/core-wasm";
import { ease, phaseLength, sampleEnter, sampleExit } from "../src/animation";

const EASINGS: Easing[] = ["linear", "easeInQuad", "easeOutQuad", "easeInOutQuad", "easeInCubic", "easeOutCubic", "easeInOutCubic", "easeOutBack"];

beforeAll(() => initCoreSync(readFileSync(new URL("../../core-wasm/pkg/deck_core_bg.wasm", import.meta.url))));

describe("animation", () => {
  it("TS easing matches the Rust core", () => {
    for (const e of EASINGS) for (let t = 0; t <= 1.0001; t += 0.05) expect(ease(e, t)).toBeCloseTo(coreEase(e, t), 12);
  });

  it("enter effects go from hidden to identity", () => {
    for (const type of ["fade", "rise", "pop", "draw", "spin"] as const) {
      const a = { type, delay: 0.5, duration: 1 };
      const before = sampleEnter(a, 0.2);
      expect(before.alpha === 0 || before.reveal === 0).toBe(true);
      expect(sampleEnter(a, 1.5)).toEqual({ alpha: 1, dx: 0, dy: 0, scale: 1, rotate: 0, reveal: 1 });
      const exited = sampleExit(a, 1.5);
      expect(exited.alpha === 0 || exited.reveal === 0).toBe(true);
    }
    expect(sampleEnter({ type: "rise", duration: 1 }, 0).dy).toBeGreaterThan(0);
  });

  it("phase length is the latest end", () => {
    const slide = { id: "s", objects: [
      { id: "a", type: "rect", x: 0, y: 0, w: 1, h: 1, enter: { type: "fade", delay: 1, duration: 0.5 } },
      { id: "b", type: "rect", x: 0, y: 0, w: 1, h: 1, enter: { type: "pop" } },
    ] } as never;
    expect(phaseLength(slide, "enter")).toBe(1.5);
    expect(phaseLength(slide, "exit")).toBe(0);
  });
});

import { phaseFx as fxAt, sampleEmphasis } from "../src/animation";
import { bulletLabels, paragraphIndents } from "../src/paragraph";

describe("emphasis", () => {
  it("is transient and composes with enter", () => {
    for (const type of ["fade", "rise", "pop", "draw", "spin"] as const) {
      const a = { type, delay: 1, duration: 1 };
      expect(sampleEmphasis(a, 0.5)).toEqual({ alpha: 1, dx: 0, dy: 0, scale: 1, rotate: 0, reveal: 1 });
      expect(sampleEmphasis(a, 2.5)).toEqual({ alpha: 1, dx: 0, dy: 0, scale: 1, rotate: 0, reveal: 1 });
    }
    expect(sampleEmphasis({ type: "pop", delay: 0, duration: 1 }, 0.5).scale).toBeGreaterThan(1.1);
    const slide = { id: "s", objects: [{ id: "a", type: "rect", x: 0, y: 0, w: 1, h: 1, enter: { type: "fade", duration: 1 }, emphasis: { type: "pop", delay: 1, duration: 1 } }] } as never;
    expect(phaseLength(slide, "enter")).toBe(2);
    expect(phaseLength(slide, "enter", () => false)).toBe(2); // emphasis still plays
    const mid = fxAt(slide, "enter", 1.5).get("a")!;
    expect(mid.alpha).toBe(1);
    expect(mid.scale).toBeGreaterThan(1);
  });
});

describe("paragraph layout", () => {
  const p = (bullet: string, level = 0, size?: number) => ({ bullet, level, runs: [{ text: "x", ...(size ? { size } : {}) }] }) as never;
  it("numbers consecutive items per level and restarts", () => {
    expect(bulletLabels([p("number"), p("number"), p("number", 1), p("number", 1), p("number"), p("none"), p("number"), p("disc", 1)])).toEqual([
      "1.", "2.", "1.", "2.", "3.", null, "1.", "◦",
    ]);
  });
  it("hangs bullets by one indent step of the base size", () => {
    expect(paragraphIndents(p("disc", 0, 40))).toEqual({ bulletX: 0, textX: 56 });
    expect(paragraphIndents(p("none", 2))).toEqual({ bulletX: 89.6, textX: 89.6 });
  });
});
