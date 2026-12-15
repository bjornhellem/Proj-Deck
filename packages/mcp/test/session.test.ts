import { mkdtempSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Op } from "@deck/core-wasm";
import { DeckSession } from "../src/session";
import { loadNodeRuntime } from "../src/runtime";

const repo = new URL("../../../", import.meta.url);
const tmp = () => mkdtempSync(join(tmpdir(), "deck-mcp-"));

/** Decodes a PNG with CanvasKit and returns a pixel reader. */
async function pixels(png: Uint8Array) {
  const { ck } = await loadNodeRuntime();
  const img = ck.MakeImageFromEncoded(png)!;
  const w = img.width();
  const h = img.height();
  const px = img.readPixels(0, 0, { width: w, height: h, colorType: ck.ColorType.RGBA_8888, alphaType: ck.AlphaType.Unpremul, colorSpace: ck.ColorSpace.SRGB })!;
  img.delete();
  return { w, h, at: (x: number, y: number) => Array.from(px.slice((y * w + x) * 4, (y * w + x) * 4 + 3)) };
}

const threeSlides: Op[] = [
  { op: "updateSlide", id: "s1", props: { background: "#101820" } },
  { op: "addObject", slide: "s1", object: { id: "dot", type: "ellipse", x: 100, y: 100, w: 200, h: 200, fill: "#ff0000" } },
  { op: "addObject", slide: "s1", object: { id: "title", type: "text", x: 400, y: 120, w: 1000, h: 160, text: [{ runs: [{ text: "Hello", size: 96, weight: 700 }] }] } },
  { op: "duplicateSlide", id: "s1", newId: "s2" },
  { op: "setTransition", slide: "s2", transition: { type: "morph" } },
  { op: "moveObject", slide: "s2", id: "dot", x: 1300, y: 600 },
  { op: "duplicateSlide", id: "s2", newId: "s3" },
  { op: "resizeObject", slide: "s3", id: "dot", x: 600, y: 250, w: 400, h: 400 },
];

describe("DeckSession", () => {
  it("creates a deck, applies ops, saves after every change, and undoes", async () => {
    const file = join(tmp(), "talk.deck.json");
    const s = await DeckSession.open(file);
    expect(existsSync(file)).toBe(true);
    await s.apply(threeSlides);
    const saved = JSON.parse(readFileSync(file, "utf8"));
    expect(saved.slides.map((x: any) => x.id)).toEqual(["s1", "s2", "s3"]);
    expect(saved.slides[1].transition).toEqual({ type: "morph" });
    expect(s.listObjects(2)).toEqual([
      { id: "dot", type: "ellipse", box: [1300, 600, 200, 200], fill: "#ff0000" },
      { id: "title", type: "text", box: [400, 120, 1000, 160], text: "Hello" },
    ]);
    // Invalid ops change nothing, on disk or in memory.
    const before = readFileSync(file, "utf8");
    await expect(s.apply([{ op: "moveObject", slide: "s9", id: "dot", x: 0, y: 0 }])).rejects.toThrow(/not found/);
    expect(readFileSync(file, "utf8")).toBe(before);
    expect(await s.undo()).toBe(true);
    expect(JSON.parse(readFileSync(file, "utf8")).slides).toHaveLength(1);
  });

  it("renders slides to PNG", async () => {
    const s = await DeckSession.open(join(tmp(), "d.deck.json"));
    await s.apply(threeSlides);
    const p = await pixels(await s.renderPng("s2", 0.5));
    expect([p.w, p.h]).toEqual([800, 450]);
    expect(p.at(700, 350)).toEqual([255, 0, 0]); // dot moved to (1300..1500, 600..800) → (650..750, 300..400)
    expect(p.at(100, 100)).toEqual([16, 24, 32]); // background
    const p1 = await pixels(await s.renderPng(1, 0.25));
    expect([p1.w, p1.h]).toEqual([400, 225]);
    expect(p1.at(50, 50)).toEqual([255, 0, 0]);
  });

  it("keeps assets in a .deck, and next to a deck.json", async () => {
    for (const name of ["a.deck", "b.deck.json"]) {
      const dir = tmp();
      const s = await DeckSession.open(join(dir, name));
      const src = s.addAsset(new URL("schema/examples/assets/aurora.jpg", repo).pathname);
      expect(src).toBe("assets/aurora.jpg");
      await s.apply([{ op: "addObject", slide: "s1", object: { id: "pic", type: "image", x: 0, y: 0, w: 1600, h: 900, src } }]);
      if (name.endsWith(".json")) expect(existsSync(join(dir, "assets/aurora.jpg"))).toBe(true);
      const again = await DeckSession.open(join(dir, name));
      expect(again.assets.get("assets/aurora.jpg")?.length).toBeGreaterThan(1000);
      const p = await pixels(await again.renderPng(1, 0.25));
      const [r, g, b] = p.at(100, 60); // the photo's pink glow, not the dark background
      expect(r).toBeGreaterThan(150);
      expect(g + b).toBeLessThan(r * 2);
    }
  });

  it("picks up changes made to the file by someone else", async () => {
    const file = join(tmp(), "c.deck.json");
    const s = await DeckSession.open(file);
    const deck = JSON.parse(readFileSync(file, "utf8"));
    deck.slides[0].notes = "edited elsewhere";
    writeFileSync(file, JSON.stringify(deck));
    expect(await s.refresh()).toBe(true);
    expect(s.doc.deck().slides[0].notes).toBe("edited elsewhere");
    // A batch applies on top of the latest file.
    await s.apply([{ op: "addSlide", slide: { id: "s2", objects: [] } }]);
    expect(JSON.parse(readFileSync(file, "utf8")).slides[0].notes).toBe("edited elsewhere");
  });
});
