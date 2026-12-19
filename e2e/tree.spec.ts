import { expect, test } from "@playwright/test";

// Tree navigation: the presenter's overlay (arrow cues, agenda topics, mini-map), the editor's
// navigation section and slide map. Uses the bundled tree sample (cover → agenda → topics → details).
const index = (p: import("@playwright/test").Page) => p.evaluate(() => (window as any).__presentation.index as number);

test.beforeEach(async ({ page }) => {
  await page.goto("/?sample=tree");
  await page.waitForFunction(() => (window as any).__deck);
});

test("tree: presenting shows where each arrow leads, the agenda's topics, and flies there", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.getByTestId("thumb-cover").click();
  await page.getByTestId("present").click();
  await expect(page.getByTestId("nav-down")).toContainText("Agenda");

  // Stepping forward in order (Space) also shows the navigation on arrival: the agenda view.
  await page.keyboard.press(" ");
  await expect(page.getByTestId("nav-topics")).toBeVisible();
  await expect(page.getByTestId("nav-agenda").getByTestId("nav-up")).toContainText("Project Tide");
  await expect(page.getByTestId("nav-topics").locator("button")).toHaveText(["1Where we are", "2What's next", "3Open questions"]);
  expect(await index(page)).toBe(1);

  // A number key flies to that topic; its cues point up to the agenda, down and to the siblings.
  await page.keyboard.press("2");
  await expect.poll(() => index(page)).toBe(5);
  await expect(page.getByTestId("nav-up")).toContainText("Agenda");
  await expect(page.getByTestId("nav-down")).toContainText("Q2 plan");
  await expect(page.getByTestId("nav-left")).toContainText("Where we are");
  await expect(page.getByTestId("nav-right")).toContainText("Open questions");

  // Clicking a cue goes there, too.
  await page.getByTestId("nav-up").click();
  await expect.poll(() => index(page)).toBe(1);

  // M cycles the overlay: always, then off.
  await page.keyboard.press("m");
  await page.keyboard.press("m");
  expect(await page.evaluate(() => (window as any).__presentation.hud.mode)).toBe("off");
  await expect(page.getByTestId("nav-hud")).not.toHaveClass(/\bon\b/);
  expect(errors).toEqual([]);
});

test("tree: the editor shows where a slide sits and where each key leads; the map rehearses the route", async ({ page }) => {
  await page.getByTestId("thumb-t1b").click();
  await expect(page.getByTestId("nav-role")).toHaveText("Under 3 · Where we are");
  await expect(page.getByTestId("exit-up")).toContainText("Where we are");
  await expect(page.getByTestId("exit-down")).toBeDisabled();
  await expect(page.getByTestId("exit-right")).toContainText("What's next");
  await page.getByTestId("exit-right").click();
  await expect(page.getByTestId("thumb-t2")).toHaveClass(/current/);

  await page.getByTestId("slide-map-open").click();
  await expect(page.getByTestId("map-t2")).toHaveClass(/current/);
  await page.keyboard.press("ArrowUp");
  await expect(page.getByTestId("map-agenda")).toHaveClass(/current/);
  await page.keyboard.press("ArrowDown");
  await expect(page.getByTestId("map-t1")).toHaveClass(/current/);
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("slide-map")).toHaveCount(0);
  await expect(page.getByTestId("thumb-t1")).toHaveClass(/current/);
});
