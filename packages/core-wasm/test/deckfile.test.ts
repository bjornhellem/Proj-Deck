import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { crc32, packDeck, readZip, referencedAssets, unpackDeck, writeZip } from "../src/index";

const enc = new TextEncoder();
const deck = {
  format: "deck/0.1",
  size: { w: 1600, h: 900 },
  theme: { colors: { bg: "#000000", fg: "#ffffff" }, fonts: { body: "Inter" } },
  slides: [
    {
      id: "s1",
      objects: [
        { id: "a", type: "image", x: 0, y: 0, w: 1, h: 1, src: "assets/a.png" },
        { id: "v", type: "video", x: 0, y: 0, w: 1, h: 1, src: "assets/v.webm", poster: "assets/a.png" },
        { id: "w", type: "embed", x: 0, y: 0, w: 1, h: 1, url: "https://example.com", fallbackImage: "https://example.com/x.png" },
        { id: "g", type: "group", x: 0, y: 0, w: 1, h: 1, children: [{ id: "b", type: "image", x: 0, y: 0, w: 1, h: 1, src: "assets/b.jpg" }] },
      ],
    },
  ],
};

describe("zip", () => {
  it("crc32 matches the reference value", () => {
    expect(crc32(enc.encode("123456789"))).toBe(0xcbf43926);
  });

  it("round-trips stored and deflated entries deterministically", async () => {
    const big = enc.encode("hello ".repeat(1000));
    const bin = new Uint8Array(300).map((_, i) => (i * 7919) & 255);
    const entries = [
      { name: "deck.json", data: big },
      { name: "assets/x.png", data: bin },
      { name: "assets/ünï.txt", data: enc.encode("unicode name") },
    ];
    const z = await writeZip(entries);
    expect(z.length).toBeLessThan(big.length); // the text was deflated
    expect(await writeZip(entries)).toEqual(z); // deterministic
    const back = await readZip(z);
    expect([...back.keys()]).toEqual(["deck.json", "assets/x.png", "assets/ünï.txt"]);
    expect(back.get("deck.json")).toEqual(big);
    expect(back.get("assets/x.png")).toEqual(bin);
  });

  it("is readable by the system unzip, and reads system zips", async () => {
    const dir = mkdtempSync(join(tmpdir(), "zip-"));
    const ours = join(dir, "ours.zip");
    writeFileSync(ours, await writeZip([{ name: "deck.json", data: enc.encode("{\"a\":1}".repeat(50)) }]));
    let unzipAvailable = true;
    try {
      execFileSync("unzip", ["-t", ours], { stdio: "pipe" });
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") unzipAvailable = false;
      else throw e;
    }
    if (!unzipAvailable) return;
    writeFileSync(join(dir, "f.txt"), "from zip(1) ".repeat(100));
    execFileSync("zip", ["-q", "-9", join(dir, "theirs.zip"), "f.txt"], { cwd: dir });
    const files = await readZip(readFileSync(join(dir, "theirs.zip")));
    expect(new TextDecoder().decode(files.get("f.txt"))).toBe("from zip(1) ".repeat(100));
  });

  it("rejects unsafe paths and corruption", async () => {
    await expect(writeZip([{ name: "../evil", data: new Uint8Array(1) }])).rejects.toThrow(/unsafe/);
    await expect(writeZip([{ name: "/abs", data: new Uint8Array(1) }])).rejects.toThrow(/unsafe/);
    const z = await writeZip([{ name: "a.txt", data: enc.encode("x".repeat(10)) }]);
    z[30 + 5 + 2] ^= 0xff; // flip a byte of the stored data
    await expect(readZip(z)).rejects.toThrow(/corrupt/);
    await expect(readZip(enc.encode("not a zip"))).rejects.toThrow(/not a zip/);
  });
});

describe(".deck packages", () => {
  it("lists referenced relative assets", () => {
    expect(referencedAssets(deck as never)).toEqual(["assets/a.png", "assets/v.webm", "assets/b.jpg"]);
  });

  it("packs deck.json with only the referenced assets and unpacks it", async () => {
    const json = JSON.stringify(deck);
    const assets = new Map([
      ["assets/a.png", new Uint8Array([1, 2, 3])],
      ["assets/v.webm", new Uint8Array([4])],
      ["assets/b.jpg", new Uint8Array([5])],
      ["assets/unused.png", new Uint8Array([6])],
    ]);
    const bytes = await packDeck(json, assets);
    const pkg = await unpackDeck(bytes);
    expect(pkg.json).toBe(json);
    expect([...pkg.assets.keys()]).toEqual(["assets/a.png", "assets/b.jpg", "assets/v.webm"]);
    expect(pkg.assets.get("assets/a.png")).toEqual(new Uint8Array([1, 2, 3]));
    await expect(unpackDeck(await writeZip([{ name: "x.json", data: enc.encode("{}") }]))).rejects.toThrow(/no deck.json/);
  });
});
