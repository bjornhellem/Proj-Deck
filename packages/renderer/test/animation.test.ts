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
