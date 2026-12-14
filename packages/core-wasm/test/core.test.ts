import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import { DeckDocument, DeckError, initCoreSync, resizeBox } from "../src/index";
// @ts-expect-error plain JS helper shared with the CI script
import { makeValidator } from "../../../scripts/schema.mjs";

const root = new URL("../../../", import.meta.url);
const demoJson = readFileSync(new URL("schema/examples/basic.deck.json", root), "utf8");

beforeAll(() => {
  initCoreSync(readFileSync(new URL("packages/core-wasm/pkg/deck_core_bg.wasm", root)));
});

describe("DeckDocument", () => {
  it("loads, edits, undoes and serialises", () => {
    const doc = DeckDocument.load(demoJson);
    expect(doc.deck().slides.map((s) => s.id)).toEqual(["s1", "s2", "s3"]);
    const cs = doc.apply([
      { op: "moveObject", slide: "s1", id: "orb", x: 10, y: 20 },
      { op: "rotateObject", slide: "s1", id: "orb", rotation: 30 },
    ]);
    expect(cs.slides).toEqual(["s1"]);
    expect(doc.slide("s1")!.objects[0]).toMatchObject({ x: 10, y: 20, rotation: 30 });
    doc.undo();
    expect(doc.toJson()).toBe(DeckDocument.load(demoJson).toJson());
  });

  it("returns structured errors and leaves the document alone", () => {
    const doc = DeckDocument.load(demoJson);
    const before = doc.toJson();
    const r = doc.tryApply([
      { op: "moveObject", slide: "s1", id: "orb", x: 1, y: 1 },
      { op: "updateObject", slide: "s1", id: "orb", props: { opacity: 3 } },
    ]);
    expect(r).toMatchObject({ ok: false, error: { code: "invalidValue", opIndex: 1 } });
    expect(doc.toJson()).toBe(before);
    expect(() => doc.apply({ op: "deleteObject", slide: "s1", id: "ghost" })).toThrow(DeckError);
    expect(() => DeckDocument.load("{}")).toThrow(DeckError);
  });

  it("writes JSON that validates against the schema (Rust ↔ schema agreement)", () => {
    const validate = makeValidator();
    const doc = DeckDocument.load(demoJson);
    // Exercise many field types, then validate the serialised result.
    doc.apply([
      { op: "groupObjects", slide: "s2", ids: ["orb", "card"] },
      { op: "setAnimation", slide: "s1", id: "title", slot: "exit", animation: { type: "fade", easing: "linear" } },
      { op: "addObject", slide: "s1", object: { id: "pic", type: "image", x: 0, y: 0, w: 10, h: 10, src: "assets/a.png", crop: { x: 0, y: 0, w: 0.5, h: 0.5 } } },
      { op: "addObject", slide: "s1", object: { id: "vid", type: "video", x: 0, y: 0, w: 10, h: 10, src: "assets/v.mp4", loop: true } },
      { op: "addObject", slide: "s1", object: { id: "web", type: "embed", x: 0, y: 0, w: 10, h: 10, url: "https://example.com" } },
      { op: "duplicateSlide", id: "s3" },
    ]);
    const out = JSON.parse(doc.toJson());
    expect(validate(out), JSON.stringify(validate.errors, null, 2)).toBe(true);
  });

  it("geometry helpers", () => {
    const doc = DeckDocument.load(demoJson);
    expect(doc.hitTest("s1", 1300, 450)).toBe("orb");
    expect(doc.hitTest("s1", 1002, 152)).toBe(null); // outside the circle, inside its box
    expect(doc.marquee("s1", 0, 0, 1600, 900).sort()).toEqual(["card", "orb", "star", "title"]);
    expect(doc.bounds("s1", ["card"])).toEqual({ x: 120, y: 600, w: 320, h: 120 });
    const snap = doc.snap("s1", ["card"], { x: 117, y: 600, w: 320, h: 120 }, 5);
    expect(snap.dx).toBe(3); // snaps back to the title's left edge at x=120
    expect(resizeBox({ x: 0, y: 0, w: 100, h: 100 }, 0, 1, 1, 150, 120)).toEqual({ x: 0, y: 0, w: 150, h: 120 });
  });
});
