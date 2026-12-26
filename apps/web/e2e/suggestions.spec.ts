import { expect, test } from "@playwright/test";
import { addChild, giveConsent, grownUpPin, makeABook, seeToast, signUpAndVerify, startKidMode } from "./helpers";

// E2E: suggestions on a page (SS-90). Every one left and every one answered
// says so in a toast (SS-241), also when the outcome is the same as the last
// one, so the address doesn't change. Synthetic data only.

test("each suggestion left and answered says so, one after another", async ({ page }) => {
  await signUpAndVerify(page, `e2e-${crypto.randomUUID()}@example.test`);
  await giveConsent(page);
  await addChild(page, "Pip");
  await startKidMode(page);
  const bookId = await makeABook(page);
  await page.goto("/kids/grown-up");
  await page.getByLabel("Grown-up PIN", { exact: true }).fill(grownUpPin);
  await page.getByRole("button", { name: "Unlock" }).click();
  await page.waitForURL("**/family");

  await page.goto(`/books/${bookId}/pages/1`);
  const suggestions = page.getByRole("region", { name: "Suggestions" });
  for (const note of ["Lovely cave.", "What is in it?"]) {
    await suggestions.getByRole("radio", { name: "A note" }).check();
    await suggestions.getByLabel("Your suggestion").fill(note);
    await suggestions.getByRole("button", { name: "Leave suggestion" }).click();
    await seeToast(page, "Your suggestion is on the page.");
    await expect(suggestions.getByText(note)).toBeVisible();
  }

  const gotIt = suggestions.getByRole("button", { name: "Got it" });
  for (const left of [1, 0]) {
    await gotIt.first().click();
    await seeToast(page, "Okay! It’s gone.");
    await expect(gotIt).toHaveCount(left);
  }
});
