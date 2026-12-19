import { expect, test, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";

// The store is exposed as window.__deck for tests.
type Obj = { id: string; x: number; y: number; w: number; h: number; rotation?: number };
const deckJson = (p: Page) => p.evaluate(() => (window as any).__deck.doc.toJson() as string);
const obj = (p: Page, id: string) => p.evaluate((id) => (window as any).__deck.object(id) as Obj, id);

/** Screen position of a slide point. */
async function screen(p: Page, x: number, y: number): Promise<[number, number]> {
  const box = (await p.getByTestId("canvas").boundingBox())!;
  const v = await p.evaluate(() => (window as any).__deck.view);
  return [box.x + v.ox + x * v.scale, box.y + v.oy + y * v.scale];
}

async function drag(p: Page, from: [number, number], to: [number, number], steps = 10) {
  await p.mouse.move(...from);
  await p.mouse.down();
  await p.mouse.move(...to, { steps });
  await p.mouse.up();
}

test.beforeEach(async ({ page }) => {
  // Force the <input type=file> / download fallbacks (no native file dialogs in tests).
  await page.addInitScript(() => {
    delete (window as any).showOpenFilePicker;
    delete (window as any).showSaveFilePicker;
  });
});

test("M1: open demo, rearrange, undo everything, save, reload, same result", async ({ page }, info) => {
  await page.goto("/");
  await page.waitForFunction(() => (window as any).__deck);

  // Open schema/examples/demo.deck.json through the Open fallback input.
  await page.getByTestId("open-input").setInputFiles("schema/examples/demo.deck.json");
  await expect(page.getByTestId("file-name")).toHaveText("demo.deck.json");
  const opened = await deckJson(page);

  // Rearrange: move the card, resize the orb, rotate the star, delete the title.
  const card = await obj(page, "card");
  await drag(page, await screen(page, card.x + 50, card.y + 50), await screen(page, card.x + 350, card.y - 250));
  const orb = await obj(page, "orb");
  await page.mouse.click(...(await screen(page, orb.x + orb.w / 2, orb.y + orb.h / 2)));
  await drag(page, await screen(page, orb.x, orb.y + orb.h), await screen(page, orb.x + 200, orb.y + orb.h - 100));
  const star = await obj(page, "star");
  await page.mouse.click(...(await screen(page, star.x + star.w / 2, star.y + star.h / 2)));
  const [rx, ry] = await screen(page, star.x + star.w / 2, star.y);
  await drag(page, [rx, ry - 28], await screen(page, star.x + star.w + 100, star.y + star.h / 2));
  await page.mouse.click(...(await screen(page, 300, 380)));
  await page.keyboard.press("Delete");

  expect((await obj(page, "card")).x).not.toBe(card.x);
  expect((await obj(page, "orb")).w).not.toBe(orb.w);
  expect((await obj(page, "star")).rotation ?? 0).not.toBe(0);
  expect(await obj(page, "title")).toBeUndefined();
  expect(await deckJson(page)).not.toBe(opened);

  // Undo everything.
  while (await page.getByTestId("undo").isEnabled()) await page.keyboard.press("ControlOrMeta+z");
  expect(await deckJson(page)).toBe(opened);

  // Redo it all, then save.
  while (await page.getByTestId("redo").isEnabled()) await page.keyboard.press("ControlOrMeta+Shift+z");
  const edited = await deckJson(page);
  expect(edited).not.toBe(opened);
  const download = page.waitForEvent("download");
  await page.getByTestId("file-menu").click();
  await page.getByTestId("save").click();
  const file = info.outputPath("saved.deck.json");
  await (await download).saveAs(file);
  expect(readFileSync(file, "utf8")).toBe(edited);

  // Reload the app and open the saved file: same document.
  await page.reload();
  await page.waitForFunction(() => (window as any).__deck);
  await page.getByTestId("open-input").setInputFiles(file);
  await expect(page.getByTestId("file-name")).toHaveText("saved.deck.json");
  expect(await deckJson(page)).toBe(edited);
  await page.screenshot({ path: info.outputPath("reloaded.png") });
});

test("invalid edits show an error and leave the document unchanged", async ({ page }) => {
  await page.goto("/");
  await page.waitForFunction(() => (window as any).__deck);
  const before = await deckJson(page);
  const orb = await obj(page, "orb");
  await page.mouse.click(...(await screen(page, orb.x + orb.w / 2, orb.y + orb.h / 2)));
  await page.getByTestId("prop-opacity").fill("5");
  await page.getByTestId("prop-opacity").press("Enter");
  await expect(page.getByTestId("error")).toContainText("opacity");
  expect(await deckJson(page)).toBe(before);
});

test("marquee and shift-click selection", async ({ page }) => {
  await page.goto("/");
  await page.waitForFunction(() => (window as any).__deck);
  await drag(page, await screen(page, 50, 250), await screen(page, 1000, 760));
  const sel = await page.evaluate(() => [...(window as any).__deck.selection].sort());
  expect(sel).toEqual(["card", "title"]);
  const orb = await obj(page, "orb");
  await page.keyboard.down("Shift");
  await page.mouse.click(...(await screen(page, orb.x + orb.w / 2, orb.y + orb.h / 2)));
  await page.keyboard.up("Shift");
  expect(await page.evaluate(() => (window as any).__deck.selection.length)).toBe(3);
});

test("perf: dragging 200 objects stays within a 60 fps frame budget", async ({ page }) => {
  await page.goto("/?stress=200");
  await page.waitForFunction(() => (window as any).__deck);
  await page.waitForTimeout(500);
  await page.keyboard.press("ControlOrMeta+a");
  expect(await page.evaluate(() => (window as any).__deck.selection.length)).toBe(200);
  await page.evaluate(() => {
    const s = (window as any).__deck;
    s.perf.apply.length = 0;
    s.perf.render.length = 0;
  });
  // Drag the whole selection around for ~120 frames.
  const [x, y] = await screen(page, 20 + 25, 20 + 20);
  await page.mouse.move(x, y);
  await page.mouse.down();
  for (let i = 0; i < 120; i++) {
    await page.mouse.move(x + 200 * Math.sin(i / 10), y + 100 * Math.cos(i / 15));
    await page.evaluate(() => new Promise(requestAnimationFrame));
  }
  await page.mouse.up();
  const perf = await page.evaluate(() => (window as any).__deck.perf);
  const p95 = (a: number[]) => [...a].sort((p, q) => p - q)[Math.floor(a.length * 0.95)];
  const apply = p95(perf.apply);
  const render = p95(perf.render);
  console.log(`200 objects, ${perf.apply.length} drag frames: p95 apply ${apply.toFixed(2)} ms, p95 render ${render.toFixed(2)} ms`);
  expect(perf.apply.length).toBeGreaterThan(60);
  expect(apply + render).toBeLessThan(16);
  // And the whole drag is one undo step.
  await page.keyboard.press("ControlOrMeta+z");
  expect(await page.evaluate(() => (window as any).__deck.doc.canUndo)).toBe(false);
});
