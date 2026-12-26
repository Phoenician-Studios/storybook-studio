import { expect, test } from "@playwright/test";
import { addChild, giveConsent, makeABook, pageReady, signUpAndVerify, startKidMode } from "./helpers";

// E2E: a child's way home from a book, and back into it (SS-217). Work typed
// just before leaving is kept. Synthetic data only.

test("a child goes home from every book screen and finds the book again", async ({ page }) => {
  await signUpAndVerify(page, `e2e-${crypto.randomUUID()}@example.test`);
  await giveConsent(page);
  await addChild(page, "Pip");
  await startKidMode(page);
  await expect(page.getByRole("heading", { name: "My books" })).toHaveCount(0);

  // Leave the planner straight after an answer, before its autosave is due.
  const home = page.getByRole("navigation", { name: "My books" }).getByRole("link", { name: "My books" });
  const shelf = page.getByRole("region", { name: "My books" });
  await page.getByRole("button", { name: "Start a story" }).click();
  await page.waitForURL("**/books/*/plan");
  await page.getByRole("button", { name: "A little dragon" }).click();
  await home.click();
  await page.waitForURL("**/kids/home");
  await expect(shelf.getByRole("link")).toHaveCount(1);
  // Named by its hero at once, with no reload (SS-218).
  await shelf.getByRole("link", { name: /A little dragon.*Keep making it/ }).click();
  await page.waitForURL("**/books/*/plan");
  await expect(page.getByRole("list", { name: "Story spine" })).toContainText("A little dragon");

  // A finished plan, then words typed on a page and left at once.
  await home.click();
  await page.waitForURL("**/kids/home");
  const bookId = await makeABook(page);
  await page.goto(`/books/${bookId}/pages/1`);
  const words = page.getByRole("textbox", { name: "Words for this page" });
  await words.click();
  await page.keyboard.type("Pip found a cave.");
  await home.click();
  await page.waitForURL("**/kids/home");
  await expect(shelf.getByRole("link")).toHaveCount(2);
  await expect(async () => {
    await page.goto(`/books/${bookId}/pages/1`);
    await expect(words).toContainText("Pip found a cave.", { timeout: 1000 });
  }).toPass();

  // The title typed on the cover replaces the hero, again at once.
  await page.goto(`/books/${bookId}/cover`);
  await page.getByLabel("Title", { exact: true }).fill("Synthetic Cave Story");
  await home.click();
  await page.waitForURL("**/kids/home");
  await expect(shelf.getByRole("link", { name: /Synthetic Cave Story/ })).toBeVisible();

  // Every book screen has it, big enough to tap, and nothing scrolls sideways on a phone.
  await page.setViewportSize({ width: 360, height: 740 });
  for (const screen of ["plan", "pages/1", "cover", "flipbook", "read"]) {
    await page.goto(`/books/${bookId}/${screen}`);
    await pageReady(page);
    await expect(home).toBeVisible();
    expect((await home.boundingBox())?.height, screen).toBeGreaterThanOrEqual(48);
    // The child's own parts of the book, as big (SS-243).
    const parts = page.getByRole("navigation", { name: "This book" }).getByRole("link");
    await expect(parts).toHaveText(["Plan", "Pages", "Cover", "See it"]);
    for (const part of await parts.all()) {
      const box = await part.boundingBox();
      expect(Math.min(box?.height ?? 0, box?.width ?? 0), screen).toBeGreaterThanOrEqual(48);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), screen).toBe(true);
    await expect(page.locator('a[href^="/family"], a[href^="/settings"]')).toHaveCount(0);
  }
  await page.goto("/kids/home");
  await pageReady(page);
  await page.addStyleTag({ content: "* { letter-spacing: 0.08em !important; }" });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});
