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
  // AI storylines need the family's consent and the helper switched on: neither is here.
  await expect(page.getByRole("button", { name: "Show me storylines" })).toHaveCount(0);
});
