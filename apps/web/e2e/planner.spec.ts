import { expect, test } from "@playwright/test";
import { giveConsent, signUpAndVerify } from "./helpers";

// E2E: the plot board is optional (SS-239). A main character, a place and a
// kind of story are enough to make the pages. Synthetic data only.

test("a parent makes a book's pages without the plot board", async ({ page }) => {
  await signUpAndVerify(page, `e2e-${crypto.randomUUID()}@example.test`);
  await giveConsent(page);
  await page.goto("/family");
  await page.getByRole("button", { name: "Write a book for your child" }).click();
  await page.waitForURL("**/books/*/plan");

  await expect(page.getByRole("button", { name: "Add card to Beginning" })).toBeHidden();
  await page.getByLabel("Name", { exact: true }).fill("Wobble-Bot");
  await page.getByLabel("Where does it happen?").fill("a moon fair");
  await expect(page.getByRole("button", { name: "Make my pages" })).toBeHidden();
  await page.getByRole("button", { name: "Funny story" }).click();

  await page.getByRole("button", { name: /: 12 pages$/ }).click();
  await page.getByRole("button", { name: "Make my pages" }).click();
  await expect(page.getByRole("heading", { name: "Your 12 pages are ready" })).toBeVisible();
  // Saving is automatic, and the way on is always there (SS-244).
  await expect(page.getByRole("status").filter({ hasText: "Saved" })).toBeVisible();
  await page.getByRole("button", { name: "Save and go to page 1" }).click();
  await page.waitForURL("**/books/*/pages/1");
  await page.getByRole("textbox", { name: "Words for this page" }).fill("Wobble-Bot rolled in.");
  await page.getByRole("button", { name: "Save and go to page 2" }).click();
  await page.waitForURL("**/books/*/pages/2");
  await page.getByRole("link", { name: "Back a page" }).click();
  await expect(page.getByRole("textbox", { name: "Words for this page" })).toHaveText("Wobble-Bot rolled in.");

  // Any page is one tap away, and words typed just before leaving are kept (SS-245).
  const pages = page.getByRole("navigation", { name: "Pages" });
  await page.getByRole("textbox", { name: "Words for this page" }).fill("Wobble-Bot rolled out.");
  await pages.getByRole("link", { name: "Page 9", exact: true }).click();
  await page.waitForURL("**/books/*/pages/9");
  await expect(pages.locator('[aria-current="page"]')).toHaveText("Page 9");
  await pages.getByRole("link", { name: "Page 1", exact: true }).click();
  await page.waitForURL("**/books/*/pages/1");
  await expect(page.getByRole("textbox", { name: "Words for this page" })).toHaveText("Wobble-Bot rolled out.");

  // On a phone the numbers scroll in their own row, with the open page in view.
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto(page.url().replace(/pages\/1$/, "pages/12"));
  await expect(pages.locator('[aria-current="page"]')).toBeInViewport({ ratio: 1 });
  for (const link of await pages.getByRole("link").all()) {
    const box = await link.boundingBox();
    expect(Math.min(box?.height ?? 0, box?.width ?? 0)).toBeGreaterThanOrEqual(48);
  }
  const menu = await pages.boundingBox();
  expect((menu?.x ?? 0) + (menu?.width ?? 0)).toBeLessThanOrEqual(360);
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.getByRole("button", { name: "Finish and see my book" }).click();
  await page.waitForURL("**/books/*/flipbook");
  await page.goBack();
  await page.getByRole("navigation", { name: "This book" }).getByRole("link", { name: "Plan" }).click();
  // AI storylines need the family's consent and the helper switched on: neither is here.
  await expect(page.getByRole("button", { name: "Show me storylines" })).toHaveCount(0);
});
