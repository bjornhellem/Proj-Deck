import { expect, test, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";

// Test hooks: window.__deck (editor store), window.__presentation (open presenter).
type Obj = { id: string; x: number; y: number; w: number; h: number; rotation?: number; opacity?: number; crop?: { x: number; y: number; w: number; h: number } };
const state = (p: Page) => p.evaluate(() => (window as any).__presentation.state());
const waitIdle = (p: Page) => p.waitForFunction(() => (window as any).__presentation?.state().phase === "idle");
/** Waits until the presenter is in the middle of a transition and returns that frame's objects. */
async function midMorph(p: Page): Promise<Obj[]> {
  await p.waitForFunction(() => {
    const s = (window as any).__presentation.state();
    return s.phase === "transition" && s.progress > 0.3 && s.progress < 0.85;
  });
  return p.evaluate(() => (window as any).__presentation.lastFrame);
}
const between = (v: number, a: number, b: number) => v > Math.min(a, b) && v < Math.max(a, b);
const p95 = (a: number[]) => [...a].sort((x, y) => x - y)[Math.floor(a.length * 0.95)];

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    delete (window as any).showOpenFilePicker;
    delete (window as any).showSaveFilePicker;
  });
});

test("M2: the demo presents with morphs across slides, enter animations and a playing video", async ({ page }, info) => {
  await page.goto("/");
  await page.waitForFunction(() => (window as any).__deck);
  await page.getByTestId("thumb-s1").click();
  await page.getByTestId("present").click();
  await waitIdle(page);
  expect(await state(page)).toMatchObject({ index: 0, count: 5 });

  // s1 → s2: the orb flies left and changes colour; the card rotates.
  await page.keyboard.press("ArrowRight");
  let f = await midMorph(page);
  const orb = f.find((o) => o.id === "orb")!;
  expect(between(orb.x, 1000, -200)).toBe(true);
  const card = f.find((o) => o.id === "card")!;
  expect(between(card.rotation!, 0, -4)).toBe(true);
  expect(f.find((o) => o.id === "title")!.opacity).toBeLessThan(1); // fading out
  await page.screenshot({ path: info.outputPath("morph-s1-s2.png") });
  await waitIdle(page);

  // s2 → s3.
  await page.keyboard.press("ArrowRight");
  f = await midMorph(page);
  expect(between(f.find((o) => o.id === "star")!.rotation!, 72, 144)).toBe(true);
  await waitIdle(page);

  // s3 → s4: the photo fades in; the video arrives with its own "pop" afterwards.
  await page.keyboard.press("ArrowRight");
  f = await midMorph(page);
  expect(f.find((o) => o.id === "photo")!.opacity).toBeGreaterThan(0);
  expect(f.some((o) => o.id === "clip")).toBe(false); // waits for its enter animation
  await waitIdle(page);
  expect((await state(page)).index).toBe(3);

  // The video autoplays.
  const video = page.locator('[data-testid=presenter] video[data-object-id="clip"]');
  await expect(video).toHaveCount(1);
  const t0 = await video.evaluate((v: HTMLVideoElement) => v.currentTime);
  await page.waitForTimeout(1000);
  const v1 = await video.evaluate((v: HTMLVideoElement) => ({ t: v.currentTime, paused: v.paused }));
  expect(v1.paused).toBe(false);
  expect(v1.t - t0).toBeGreaterThan(0.3);

  // s4 → s5: the photo grows to full-bleed and its crop is interpolated (Ken Burns).
  await page.keyboard.press("ArrowRight");
  f = await midMorph(page);
  const photo = f.find((o) => o.id === "photo")!;
  expect(between(photo.w, 800, 1600)).toBe(true);
  expect(between(photo.crop!.x, 0, 0.1)).toBe(true);
  await waitIdle(page);

  // Smoothness: CPU work per animation frame (software GL in CI; a GPU is faster).
  const perf = await page.evaluate(() => (window as any).__presentation.perf);
  console.log(`presenter: ${perf.work.length} frames, p95 work ${p95(perf.work).toFixed(2)} ms, p50 interval ${[...perf.interval].sort((a: number, b: number) => a - b)[perf.interval.length >> 1].toFixed(1)} ms`);
  expect(p95(perf.work)).toBeLessThan(16);

  // Left goes back; Escape returns to the editor on the slide shown.
  await page.keyboard.press("ArrowLeft");
  expect((await state(page)).index).toBe(3);
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("presenter")).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).__deck.slideId)).toBe("s4");
});

test("M2: embeds that refuse to be framed or can't be reached show the fallback and a link", async ({ page }) => {
  const html = { "content-type": "text/html", "access-control-allow-origin": "*" };
  await page.route("https://ok.example/**", (r) => r.fulfill({ headers: html, body: "<h1>Hello from a live page</h1>" }));
  await page.route("https://refuses.example/**", (r) =>
    r.fulfill({ headers: { ...html, "x-frame-options": "DENY", "access-control-expose-headers": "x-frame-options" }, body: "<h1>no framing</h1>" }),
  );
  await page.route("https://csp.example/**", (r) =>
    r.fulfill({ headers: { ...html, "content-security-policy": "frame-ancestors 'self'", "access-control-expose-headers": "content-security-policy" }, body: "x" }),
  );
  await page.route("https://down.example/**", (r) => r.abort("connectionrefused"));
  await page.goto("/");
  await page.waitForFunction(() => (window as any).__deck);
  await page.evaluate(() => {
    const s = (window as any).__deck;
    const embed = (id: string, url: string, x: number) => ({ op: "addObject", slide: "s1", object: { id, type: "embed", x, y: 40, w: 360, h: 240, url, fallbackImage: "assets/aurora.jpg" } });
    s.apply([embed("ok", "https://ok.example/", 20), embed("refused", "https://refuses.example/", 400), embed("csp", "https://csp.example/", 780), embed("down", "https://down.example/", 1160)]);
  });
  await page.getByTestId("present").click();
  const box = (id: string) => page.locator(`[data-testid=presenter] .deck-embed[data-object-id="${id}"]`);
  await expect(box("ok")).toHaveAttribute("data-state", "loaded");
  await expect(page.frameLocator(`[data-testid=presenter] .deck-embed[data-object-id="ok"] iframe`).locator("h1")).toHaveText("Hello from a live page");
  for (const [id, reason] of [["refused", "refused"], ["csp", "refused"], ["down", "unreachable"]]) {
    await expect(box(id)).toHaveAttribute("data-state", "fallback");
    await expect(box(id)).toHaveAttribute("data-reason", reason);
    await expect(box(id).locator("a.deck-embed-fallback")).toBeVisible();
    await expect(box(id).locator("iframe")).toHaveCount(0);
  }
  await expect(box("refused").locator("a")).toHaveAttribute("href", "https://refuses.example/");
});

test("M2: insert and crop an image, save as .deck, reopen with assets", async ({ page }, info) => {
  await page.goto("/");
  await page.waitForFunction(() => (window as any).__deck);
  await page.getByTestId("thumb-s2").click();
  await page.getByTestId("media-input").setInputFiles("schema/examples/assets/aurora.jpg");
  await page.waitForFunction(() => (window as any).__deck.object("image-1"));
  const img = await page.evaluate(() => (window as any).__deck.object("image-1"));
  expect(img.src).toBe("assets/aurora-2.jpg"); // aurora.jpg is already taken by the demo
  expect(img.w / img.h).toBeCloseTo(1600 / 1000, 1);

  await page.getByTestId("crop-x").fill("0.25");
  await page.getByTestId("crop-x").press("Enter");
  expect((await page.evaluate(() => (window as any).__deck.object("image-1"))).crop).toEqual({ x: 0.25, y: 0, w: 1, h: 1 });
  // An invalid crop is refused by the core.
  await page.getByTestId("crop-w").fill("2");
  await page.getByTestId("crop-w").press("Enter");
  await expect(page.getByTestId("error")).toContainText("crop");

  const edited = await page.evaluate(() => (window as any).__deck.doc.toJson());
  const download = page.waitForEvent("download");
  await page.getByTestId("file-menu").click();
  await page.getByTestId("save").click();
  const dl = await download;
  expect(dl.suggestedFilename()).toBe("demo.deck");
  const file = info.outputPath("saved.deck");
  await dl.saveAs(file);
  expect(readFileSync(file).subarray(0, 2).toString()).toBe("PK");

  await page.reload();
  await page.waitForFunction(() => (window as any).__deck);
  await page.getByTestId("open-input").setInputFiles(file);
  await expect(page.getByTestId("file-name")).toHaveText("saved.deck");
  expect(await page.evaluate(() => (window as any).__deck.doc.toJson())).toBe(edited);
  const files = await page.evaluate(() => [...(window as any).__deck.assets.files.keys()].sort());
  expect(files).toEqual(["assets/aurora-2.jpg", "assets/aurora.jpg", "assets/loop-poster.jpg", "assets/loop.webm"]);
  const loaded = await page.evaluate(async () => !!(await (window as any).__deck.images.whenLoaded("assets/aurora-2.jpg")));
  expect(loaded).toBe(true);
});

test("M2: the standalone player plays a .deck from a static web server", async ({ page }) => {
  await page.goto("http://localhost:4180/");
  await page.waitForFunction(() => (document.querySelector("deck-player") as any)?.player);
  const pres = () => page.evaluate(() => (document.querySelector("deck-player") as any).player.presentation.state());
  const idle = () => page.waitForFunction(() => (document.querySelector("deck-player") as any).player.presentation.state().phase === "idle");
  expect(await pres()).toMatchObject({ index: 0, count: 5 });
  await idle();
  await page.locator("deck-player").click(); // click advances (and focuses for keys)
  await idle();
  for (let i = 0; i < 2; i++) {
    await page.keyboard.press("ArrowRight");
    await idle();
  }
  expect((await pres()).index).toBe(3);
  const video = page.locator('deck-player video[data-object-id="clip"]');
  await page.waitForTimeout(800);
  expect(await video.evaluate((v: HTMLVideoElement) => !v.paused && v.currentTime > 0.2)).toBe(true);
  // Assets come from inside the .deck (blob URLs), not the server.
  expect(await video.getAttribute("src")).toMatch(/^blob:/);
});
