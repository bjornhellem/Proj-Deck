import { expect, test, type Page } from "@playwright/test";

const obj = (p: Page, id: string) => p.evaluate((id) => (window as any).__deck.object(id), id);
async function screen(p: Page, x: number, y: number): Promise<[number, number]> {
  const box = (await p.getByTestId("canvas").boundingBox())!;
  const v = await p.evaluate(() => (window as any).__deck.view);
  return [box.x + v.ox + x * v.scale, box.y + v.oy + y * v.scale];
}

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await page.waitForFunction(() => (window as any).__deck);
});

test("M3: rich text editing in place, one undo step for the session", async ({ page }, info) => {
  const before = await obj(page, "title");
  await page.mouse.dblclick(...(await screen(page, 300, 360)));
  const editor = page.locator("[data-testid=text-editor] .ProseMirror");
  await expect(editor).toBeFocused();
  await expect(editor).toHaveText("Slides as data");

  // Bold-toggle and recolour the last word.
  await page.keyboard.press("End");
  for (let i = 0; i < 4; i++) await page.keyboard.press("Shift+ArrowLeft");
  await page.keyboard.press("ControlOrMeta+i");
  await page.getByTestId("text-props").locator(".swatch").nth(2).click(); // theme.accent

  // A numbered list with a nested item, at a smaller size.
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await page.getByTestId("fmt-size").fill("40");
  await page.getByTestId("fmt-size").press("Enter");
  await page.getByTestId("fmt-numbers").click();
  await page.keyboard.type("One");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Nested");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.type("Two");
  await expect(page.locator("[data-testid=text-editor] p.has-bullet")).toHaveCount(3);
  await expect(page.locator("[data-testid=text-editor] p.has-bullet").nth(2)).toHaveAttribute("data-label", "2.");
  await page.screenshot({ path: info.outputPath("editing.png") });
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("text-editor")).toHaveCount(0);

  const t = (await obj(page, "title")).text;
  expect(t[0].runs).toEqual([
    { text: "Slides as ", font: "theme.heading", size: 104, weight: 600 },
    { text: "data", font: "theme.heading", size: 104, weight: 600, italic: true, color: "theme.accent" },
  ]);
  expect(t.slice(1).map((p: any) => [p.runs[0].text, p.bullet, p.level ?? 0, p.runs[0].size])).toEqual([
    ["One", "number", 0, 40],
    ["Nested", "number", 1, 40],
    ["Two", "number", 0, 40],
  ]);
  expect((await obj(page, "title")).h).toBeGreaterThan(before.h); // grew to fit
  await page.screenshot({ path: info.outputPath("rendered.png") });

  // The whole editing session is one undo step.
  await page.keyboard.press("ControlOrMeta+z");
  expect(await obj(page, "title")).toEqual(before);
});

test("M3: formatting a whole box, and typing into a new text box", async ({ page }) => {
  await page.mouse.click(...(await screen(page, 300, 360)));
  await page.getByTestId("fmt-align-center").click();
  await page.getByTestId("fmt-italic").click();
  const t = (await obj(page, "title")).text;
  expect(t[0].align).toBe("center");
  expect(t[0].runs.every((r: any) => r.italic)).toBe(true);

  await page.getByTestId("object-menu").click();
  await page.getByTestId("add-text").click();
  const editor = page.locator("[data-testid=text-editor] .ProseMirror");
  await expect(editor).toBeFocused();
  await page.keyboard.type("Hello"); // replaces the selected placeholder
  await page.keyboard.press("ControlOrMeta+b");
  await page.keyboard.type(" world");
  await page.keyboard.press("Escape");
  expect((await obj(page, "text-1")).text).toEqual([{ runs: [{ text: "Hello", size: 64 }, { text: " world", size: 64, weight: 700 }] }]);
});

test("M3: animation panel sets effects and build order, and previews the slide", async ({ page }) => {
  await page.getByTestId("thumb-s3").click();
  await page.getByTestId("tab-animate").click();
  // s3: 'end' has an enter fade; add one to the orb... the orb morphs in from s2, so the panel says it's skipped.
  await page.evaluate(() => (window as any).__deck.select(["orb"]));
  await expect(page.getByTestId("anim-enter-skipped")).toBeVisible();
  await page.evaluate(() => (window as any).__deck.select(["end"]));
  await expect(page.getByTestId("anim-enter-skipped")).toHaveCount(0);
  await page.getByTestId("anim-emphasis-type").selectOption("pop");
  await page.getByTestId("anim-enter-delay").fill("1.5");
  await page.getByTestId("anim-enter-delay").press("Enter");
  let end = await obj(page, "end");
  expect(end.enter).toEqual({ type: "fade", delay: 1.5, duration: 0.6 });
  expect(end.emphasis).toEqual({ type: "pop", duration: 0.8 });

  // Add a second animated object, then order and sequence the build.
  await page.evaluate(() =>
    (window as any).__deck.apply({ op: "addObject", slide: "s3", object: { id: "dot", type: "ellipse", x: 100, y: 100, w: 80, h: 80, fill: "theme.accent", enter: { type: "pop", duration: 0.4 } } }),
  );
  const items = page.getByTestId("build-enter").locator("li");
  await expect(items).toHaveCount(2);
  await expect(items.nth(0)).toHaveAttribute("data-testid", "build-item-dot"); // 0s before 1.5s
  await items.nth(1).getByTitle("Earlier").click();
  await expect(items.nth(0)).toHaveAttribute("data-testid", "build-item-end");
  await page.getByTestId("build-enter-sequence").click();
  end = await obj(page, "end");
  const dot = await obj(page, "dot");
  expect([end.enter.delay, dot.enter.delay]).toEqual([0, 0.6]); // one after another

  // Preview: s2 → s3 with the real presenter, then it closes itself.
  await page.getByTestId("preview-animations").click();
  await page.waitForFunction(() => (window as any).__preview?.state().phase === "transition");
  await page.waitForFunction(() => (window as any).__preview?.state().phase === "enter");
  await expect(page.getByTestId("preview")).toBeVisible();
  await page.waitForFunction(() => !(window as any).__preview, null, { timeout: 15000 });
  await expect(page.getByTestId("preview")).toHaveCount(0);
});

test("M3: morph preview highlights objects that morph into the next slide", async ({ page }, info) => {
  const target = await page.evaluate(() => {
    const t = (window as any).__deck.morphTarget;
    return { index: t.index, ids: t.ids };
  });
  expect(target).toEqual({ index: 1, ids: ["orb", "card", "star"] });
  await page.mouse.click(...(await screen(page, 1300, 450)));
  await expect(page.getByTestId("morph-note")).toContainText("Morphs into slide 2");

  // The violet outline is drawn on the chrome canvas around the card (not selected).
  const violetNearCard = async () => {
    const [x, y] = await screen(page, 120, 660); // card's left edge, mid-height
    return page.evaluate(([x, y]) => {
      const c = document.querySelector("canvas.chrome") as HTMLCanvasElement;
      const r = c.getBoundingClientRect();
      const d = c.getContext("2d")!.getImageData(Math.round((x - r.left) * devicePixelRatio) - 3, Math.round((y - r.top) * devicePixelRatio) - 3, 7, 7).data;
      for (let i = 0; i < d.length; i += 4) if (d[i] > 140 && d[i + 2] > 200 && d[i + 1] < 160) return true;
      return false;
    }, [x, y]);
  };
  await expect.poll(violetNearCard).toBe(true);
  await page.screenshot({ path: info.outputPath("morph-preview.png") });
  await page.getByTestId("toggle-morphs").click();
  await expect.poll(violetNearCard).toBe(false);

  // The last slide has no next slide: nothing to preview.
  await page.getByTestId("thumb-s5").click();
  expect(await page.evaluate(() => (window as any).__deck.morphTarget)).toBe(null);
});
