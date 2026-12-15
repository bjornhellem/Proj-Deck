import { expect, test } from "@playwright/test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

// A scripted agent: the calls an AI would make over MCP for the request
// "Make a three-slide deck introducing Project Tide, with morph transitions."
// (The server is the real one, started over stdio exactly as an MCP client does.)

const PORT = 4410;
const deckUrl = `http://127.0.0.1:${PORT}/deck`;

async function startAgent(file: string) {
  const client = new Client({ name: "e2e-agent", version: "0" });
  await client.connect(new StdioClientTransport({ command: "node", args: ["packages/mcp/dist/server.js", file, "--http", String(PORT)], stderr: "ignore" }));
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const r = (await client.callTool({ name, arguments: args })) as { content: any[]; isError?: boolean };
    return r;
  };
  return { client, call };
}

const slideOne = [
  { op: "updateSlide", id: "s1", props: { background: "theme.bg" } },
  { op: "addObject", slide: "s1", object: { id: "wave", type: "ellipse", x: 900, y: 120, w: 640, h: 640, fill: "theme.accent" } },
  { op: "addObject", slide: "s1", object: { id: "band", type: "rect", x: 120, y: 620, w: 380, h: 110, radius: 55, fill: "theme.muted" } },
  {
    op: "addObject",
    slide: "s1",
    object: {
      id: "title", type: "text", x: 120, y: 260, w: 780, h: 300,
      text: [
        { runs: [{ text: "Project Tide", size: 120, weight: 700, font: "theme.heading" }] },
        { runs: [{ text: "Cleaner oceans, one coastline at a time.", size: 40, color: "theme.sun" }] },
      ],
      enter: { type: "rise", delay: 0.2, duration: 0.7 },
    },
  },
];

test("M4: an agent builds a three-slide morph deck over MCP while the editor shows it live", async ({ page }, info) => {
  const file = join(mkdtempSync(join(tmpdir(), "m4-")), "tide.deck");
  const { client, call } = await startAgent(file);
  try {
    // The person opens the live view the server prints.
    await page.goto(`/?deck=${encodeURIComponent(deckUrl)}`);
    await page.waitForFunction(() => (window as any).__deck);
    await expect(page.getByTestId("file-name")).toHaveText("tide.deck");
    const slidesInEditor = () => page.evaluate(() => (window as any).__deck.doc.deck().slides.map((s: any) => `${s.id}:${s.objects.length}`).join(" "));
    expect(await slidesInEditor()).toBe("s1:0");

    // 1. Orient.
    expect((await call("get_guide")).content[0].text).toMatch(/Fast morph workflow/);
    expect((await call("get_deck")).content[0].text).toMatch(/1600×900 · 1 slide/);

    // 2. Slide 1 — the editor follows.
    expect((await call("apply_ops", { ops: slideOne })).isError).toBeFalsy();
    await expect.poll(slidesInEditor).toBe("s1:3");
    await expect(page.getByTestId("notice")).toHaveText("Updated from disk");

    // 3. Slides 2 and 3 by duplicating (ids kept → morph). The first try has a typo; the error says where.
    const bad = await call("apply_ops", { ops: [{ op: "duplicateSlide", id: "s1", newId: "s2" }, { op: "moveObject", slide: "s2", id: "wavee", x: 0, y: 0 }] });
    expect(bad.isError).toBe(true);
    expect(bad.content[0].text).toMatch(/"opIndex": 1/);
    expect(bad.content[0].text).toMatch(/wavee/);
    const ok = await call("apply_ops", {
      ops: [
        { op: "duplicateSlide", id: "s1", newId: "s2" },
        { op: "setTransition", slide: "s2", transition: { type: "morph", duration: 1 } },
        { op: "resizeObject", slide: "s2", id: "wave", x: -260, y: 380, w: 900, h: 900 },
        { op: "updateObject", slide: "s2", id: "wave", props: { fill: "theme.muted", opacity: 0.7 } },
        { op: "resizeObject", slide: "s2", id: "band", x: 700, y: 180, w: 780, h: 540 },
        { op: "updateObject", slide: "s2", id: "band", props: { radius: 40, fill: "theme.accent" } },
        { op: "rotateObject", slide: "s2", id: "band", rotation: -3 },
        { op: "deleteObject", slide: "s2", id: "title" },
        {
          op: "addObject", slide: "s2",
          object: {
            id: "facts", type: "text", x: 780, y: 260, w: 640, h: 380,
            text: [
              { runs: [{ text: "What we do", size: 56, weight: 700, font: "theme.heading", color: "#ffffff" }] },
              { bullet: "disc", runs: [{ text: "Map plastic hot spots", size: 36, color: "#ffffff" }] },
              { bullet: "disc", runs: [{ text: "Train local crews", size: 36, color: "#ffffff" }] },
              { bullet: "disc", runs: [{ text: "Recycle what we collect", size: 36, color: "#ffffff" }] },
            ],
            enter: { type: "fade", delay: 0.1, duration: 0.5 },
          },
        },
        { op: "duplicateSlide", id: "s2", newId: "s3" },
        { op: "setTransition", slide: "s3", transition: { type: "morph", duration: 1.1 } },
        { op: "resizeObject", slide: "s3", id: "wave", x: 600, y: 150, w: 400, h: 400 },
        { op: "updateObject", slide: "s3", id: "wave", props: { fill: "theme.sun", opacity: null } },
        { op: "resizeObject", slide: "s3", id: "band", x: 300, y: 620, w: 1000, h: 140 },
        { op: "updateObject", slide: "s3", id: "band", props: { radius: 70, fill: "theme.muted" } },
        { op: "rotateObject", slide: "s3", id: "band", rotation: 0 },
        { op: "deleteObject", slide: "s3", id: "facts" },
        {
          op: "addObject", slide: "s3",
          object: { id: "cta", type: "text", x: 300, y: 650, w: 1000, h: 80, verticalAlign: "middle", text: [{ align: "center", runs: [{ text: "Join a cleanup this spring", size: 48, weight: 600, font: "theme.heading" }] }] },
        },
      ],
    });
    expect(ok.isError).toBeFalsy();
    await expect.poll(slidesInEditor).toBe("s1:3 s2:3 s3:3");

    // 4. The agent checks its work.
    for (const s of [1, 2, 3]) {
      const r = await call("render_slide_png", { slide: s });
      expect(r.content[0].mimeType).toBe("image/png");
      writeFileSync(info.outputPath(`agent-render-${s}.png`), Buffer.from(r.content[0].data, "base64"));
    }

    // 5. The file on disk is a valid .deck with morphs into slides 2 and 3.
    const zip = readFileSync(file);
    expect(zip.subarray(0, 2).toString()).toBe("PK");
    const morphs = await page.evaluate(() => (window as any).__deck.doc.deck().slides.map((s: any) => s.transition?.type ?? "none"));
    expect(morphs).toEqual(["none", "morph", "morph"]);
    await page.getByTestId("thumb-s1").click();
    expect(await page.evaluate(() => (window as any).__deck.morphTarget.ids)).toEqual(["wave", "band"]);
    await page.screenshot({ path: info.outputPath("editor-live.png") });

    // 6. A local unsaved edit + an agent edit: the editor asks instead of overwriting.
    await page.evaluate(() => (window as any).__deck.apply({ op: "moveObject", slide: "s1", id: "band", x: 140, y: 620 }));
    await call("apply_ops", { ops: [{ op: "setText", slide: "s3", id: "cta", text: [{ align: "center", runs: [{ text: "Join us this spring", size: 48, weight: 600, font: "theme.heading" }] }] }] });
    await expect(page.getByTestId("conflict")).toBeVisible();
    await page.getByTestId("conflict").getByText("Load the new version").click();
    await expect(page.getByTestId("conflict")).toHaveCount(0);
    expect(await page.evaluate(() => (window as any).__deck.doc.deck().slides[2].objects[2].text[0].runs[0].text)).toBe("Join us this spring");

    // 7. Present it: the morph into slide 2 interpolates the wave.
    await page.getByTestId("thumb-s1").click();
    await page.getByTestId("present").click();
    await page.waitForFunction(() => (window as any).__presentation?.state().phase === "idle");
    await page.keyboard.press("ArrowRight");
    await page.waitForFunction(() => {
      const s = (window as any).__presentation.state();
      return s.phase === "transition" && s.progress > 0.4 && s.progress < 0.8;
    });
    const wave = await page.evaluate(() => (window as any).__presentation.lastFrame.find((o: any) => o.id === "wave"));
    expect(wave.x).toBeGreaterThan(-260);
    expect(wave.x).toBeLessThan(900);
    await page.screenshot({ path: info.outputPath("present-morph.png") });
  } finally {
    await client.close();
  }
});
