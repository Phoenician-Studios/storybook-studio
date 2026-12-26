import { expect, test, type Page } from "@playwright/test";
import { giveConsent, pageReady, signUpAndVerify } from "./helpers";

// E2E: the page editor's layout (SS-246). One frame on every screen size: the
// panels beside the page on a wide window, under it on a tablet or a phone,
// and never a sideways scroll. Synthetic data only.

async function box(page: Page, testId: string) {
  const found = await page.getByTestId(testId).boundingBox();
  if (!found) throw new Error(`${testId} is not on the page`);
  return found;
}

test("the page editor fits a wide window, a tablet and a phone", async ({ page }) => {
  await signUpAndVerify(page, `e2e-${crypto.randomUUID()}@example.test`);
  await giveConsent(page);
  await page.goto("/family");
  await page.getByRole("button", { name: "Write a book for your child" }).click();
  await page.waitForURL("**/books/*/plan");
  await page.getByLabel("Name", { exact: true }).fill("Wobble-Bot");
  await page.getByLabel("Where does it happen?").fill("a moon fair");
  await page.getByRole("button", { name: "Funny story" }).click();
  await page.getByRole("button", { name: /: 12 pages$/ }).click();
  await page.getByRole("button", { name: "Make my pages" }).click();
  await expect(page.getByRole("heading", { name: "Your 12 pages are ready" })).toBeVisible();
  await page.goto(page.url().replace(/plan$/, "pages/1"));
  await pageReady(page);

  const layouts = page.getByRole("region", { name: "Page layout" });
  const words = page.getByRole("textbox", { name: "Words for this page" });
  const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);

  await page.setViewportSize({ width: 1900, height: 950 });
  // The panels are beside the page, and what follows lines up under it.
  await expect.poll(async () => ((await layouts.boundingBox())?.x ?? 0) > (await box(page, "page")).x + (await box(page, "page")).width).toBe(true);
  const tools = await page.getByRole("navigation", { name: "Drawing tools" }).boundingBox();
  const suggestions = await page.getByRole("region", { name: "Suggestions" }).boundingBox();
  expect(suggestions?.x).toBeCloseTo(tools?.x ?? 0, 0);

  // The words break at the same places however small the page is drawn.
  await words.click();
  await page.keyboard.type("Wobble-Bot rolled into the moon fair and nobody at all had seen a robot dance before.");
  const height = () => words.evaluate((element) => element.scrollHeight);
  const lines = await height();

  for (const width of [1280, 1024, 768, 390, 360]) {
    await page.setViewportSize({ width, height: 900 });
    await expect.poll(fits, { message: `${width} px` }).toBe(true);
    const shown = await box(page, "page");
    expect(shown.x, `${width} px`).toBeGreaterThanOrEqual(0);
    expect(shown.x + shown.width, `${width} px`).toBeLessThanOrEqual(width);
    expect(await height(), `${width} px`).toBe(lines);
  }

  // Drawing still lands on a small page.
  const area = await page.getByTestId("drawing-canvas").boundingBox();
  if (!area) throw new Error("no canvas");
  await page.getByTestId("drawing-canvas").scrollIntoViewIfNeeded();
  await page.getByTestId("drawing-canvas").click({ position: { x: area.width / 2, y: area.height / 2 } });
  await page.getByRole("button", { name: "Two-page spread" }).click();
  await expect.poll(fits).toBe(true);
});
