import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { Slide } from "@deck/core-wasm";
import { buildTree, cameraPath, exits, slideTitle, target, travelTime, type Move } from "../src/tree";

const SIZE = { w: 1600, h: 900 };
const example = JSON.parse(readFileSync(new URL("../../../schema/examples/tree.deck.json", import.meta.url), "utf8")) as { slides: Slide[] };
const ids = example.slides.map((s) => s.id);
const tree = buildTree(example.slides, SIZE);
const go = (from: string, m: Move) => {
  const t = target(tree, ids.indexOf(from), m);
  return t === null ? null : ids[t];
};

describe("tree navigation", () => {
  it("builds the tree from parents", () => {
    expect(tree.active).toBe(true);
    expect(tree.roots.map((i) => ids[i])).toEqual(["cover", "end"]);
    expect(ids[tree.agenda]).toBe("agenda");
    expect(tree.children[ids.indexOf("agenda")].map((i) => ids[i])).toEqual(["t1", "t2", "t3"]);
  });

  it("moves around the map", () => {
    expect(go("cover", "down")).toBe("agenda");
    expect(go("agenda", "down")).toBe("t1");
    expect(go("t1", "right")).toBe("t2");
    expect(go("t3", "right")).toBe(null);
    expect(go("t1b", "up")).toBe("t1");
    expect(go("t1b", "agenda")).toBe("agenda");
    expect(go("t2a", "home")).toBe("cover");
    expect(go("cover", "right")).toBe("end");
    expect(go("t3", "down")).toBe(null);
  });

  it("knows where every arrow leads, carrying on in deck order past the last sibling", () => {
    const at = (id: string) => {
      const e = exits(tree, ids.indexOf(id));
      const name = (i: number | null) => (i === null ? null : ids[i]);
      return { up: name(e.up), down: name(e.down), left: name(e.left), right: name(e.right), leftInOrder: e.leftInOrder, rightInOrder: e.rightInOrder };
    };
    expect(at("agenda")).toEqual({ up: "cover", down: "t1", left: "cover", right: "t1", leftInOrder: true, rightInOrder: true });
    expect(at("t2")).toEqual({ up: "agenda", down: "t2a", left: "t1", right: "t3", leftInOrder: false, rightInOrder: false });
    expect(at("t1b")).toEqual({ up: "t1", down: null, left: "t1a", right: "t2", leftInOrder: false, rightInOrder: true });
    expect(at("end")).toEqual({ up: null, down: null, left: "cover", right: null, leftInOrder: false, rightInOrder: false });
  });

  it("names slides by their first text", () => {
    expect(slideTitle(example.slides, ids.indexOf("agenda"))).toBe("Agenda");
    expect(slideTitle([{ id: "x", objects: [] }], 0)).toBe("Slide 1");
    expect(slideTitle(example.slides, ids.indexOf("t1"), 8)).toBe("Where w…");
    // The biggest text wins over a small breadcrumb above it; words beat a big section number.
    const big = (text: string, size: number) => ({ id: `t${size}`, type: "text" as const, x: 0, y: 0, w: 100, h: 50, text: [{ runs: [{ text, size }] }] });
    expect(slideTitle([{ id: "s", objects: [big("Agenda › 01", 20), big("01", 200), big("Why local", 80)] }], 0)).toBe("Why local");
  });

  it("ignores parents that are missing, later, or itself", () => {
    const t = buildTree([{ id: "a", objects: [], parent: "b" }, { id: "b", objects: [], parent: "zz" }, { id: "c", objects: [] }], SIZE);
    expect(t.parent).toEqual([-1, -1, -1]);
    expect(t.active).toBe(false);
  });

  it("falls back to the highest hub as agenda", () => {
    const t = buildTree([{ id: "a", objects: [] }, { id: "b", objects: [], parent: "a" }, { id: "c", objects: [], parent: "a" }], SIZE);
    expect(t.agenda).toBe(0);
  });

  it("lays slides out without overlaps, parents above children", () => {
    for (let i = 0; i < ids.length; i++)
      for (let j = i + 1; j < ids.length; j++) {
        const a = tree.pos[i];
        const b = tree.pos[j];
        expect(Math.abs(a.x - b.x) >= SIZE.w || Math.abs(a.y - b.y) >= SIZE.h).toBe(true);
      }
    tree.parent.forEach((p, i) => p >= 0 && expect(tree.pos[i].y).toBeGreaterThan(tree.pos[p].y));
  });

  it("flies a smooth camera path that pulls back mid-way and lands exactly", () => {
    const path = cameraPath({ x: 0, y: 0, w: 1600 }, { x: 4000, y: 1400, w: 1600 });
    expect(path.at(0)).toEqual({ x: 0, y: 0, w: 1600 });
    expect(path.at(1)).toEqual({ x: 4000, y: 1400, w: 1600 });
    expect(path.at(0.5).w).toBeGreaterThan(1600 * 1.5);
    let last = -1;
    for (let s = 0; s <= 1.0001; s += 0.05) {
      const c = path.at(Math.min(1, s));
      expect(c.x).toBeGreaterThanOrEqual(last);
      last = c.x;
    }
    expect(travelTime(path)).toBeGreaterThan(0.7);
    expect(travelTime(path)).toBeLessThan(2);
  });
});
