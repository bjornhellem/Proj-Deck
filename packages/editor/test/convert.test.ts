import { describe, expect, it } from "vitest";
import type { Paragraph } from "@deck/core-wasm";
import { fromDoc, toDoc } from "../src/text/convert";

describe("deck text ↔ ProseMirror", () => {
  it("round-trips paragraphs, runs and attributes", () => {
    const text: Paragraph[] = [
      { align: "center", runs: [{ text: "Slides ", size: 104, weight: 600, font: "theme.heading" }, { text: "as data", size: 104, weight: 600, font: "theme.heading", color: "theme.accent", italic: true }] },
      { bullet: "disc", level: 1, lineHeight: 1.4, runs: [{ text: "point", underline: true }] },
      { bullet: "number", spaceBefore: 12, runs: [{ text: "one" }] },
    ];
    expect(fromDoc(toDoc(text))).toEqual(text);
  });

  it("merges adjacent runs with the same style and drops defaults", () => {
    const back = fromDoc(toDoc([{ align: "left", bullet: "none", level: 0, runs: [{ text: "a", weight: 400 }, { text: "b" }] }]));
    expect(back).toEqual([{ runs: [{ text: "ab" }] }]);
  });

  it("keeps the style of empty lines from their neighbours", () => {
    const back = fromDoc(toDoc([{ runs: [{ text: "Big", size: 96 }] }, { runs: [] }, { runs: [{ text: "small", size: 20 }] }]));
    expect(back[1]).toEqual({ runs: [{ text: "", size: 96 }] });
    const first = fromDoc(toDoc([{ runs: [] }, { runs: [{ text: "x", size: 20 }] }]));
    expect(first[0]).toEqual({ runs: [{ text: "", size: 20 }] });
    expect(fromDoc(toDoc([]))).toEqual([{ runs: [{ text: "" }] }]);
  });
});
