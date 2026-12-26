import { expect, test } from "@playwright/test";
import { addChild, giveConsent, grownUpPin, makeABook, pageReady, seeToast, signUpAndVerify, startKidMode, unlockGate } from "./helpers";

// E2E: the parent approval gate (SS-96, docs/approval.md). A child makes a
// book in kid mode and sends it for approval from the flipbook; the parent
// leaves kid mode with the grown-up PIN, opens the book's print checks, ticks
// "I've looked through all the pages" and approves it for print. Synthetic
// data only.

test("a child sends a book for approval, and the parent approves it with the grown-up PIN", async ({ page }) => {
  await signUpAndVerify(page, `e2e-${crypto.randomUUID()}@example.test`);
  await giveConsent(page);
  await addChild(page, "Pip");

  // Kid mode: the child signs in with their pictures and makes a book.
  await startKidMode(page);
  const bookId = await makeABook(page);

  // The child sends it from the flipbook.
  await page.goto(`/books/${bookId}/flipbook`);
  await page.getByRole("button", { name: "Send for approval" }).click();
  await seeToast(page, "Sent! A grown-up will look at your book.");
  await expect(page.getByText("Your book is waiting for a grown-up to look at it.")).toBeVisible();
  // A reload keeps the address but doesn't say it again (SS-241).
  await page.reload();
  await expect(page.getByText("Your book is waiting for a grown-up to look at it.")).toBeVisible();
  await expect(page.locator("[data-toast]")).toHaveCount(0);

  // A child can't approve: the print checks are in the parent area, closed in kid mode.
  await page.goto(`/books/${bookId}/preview`);
  await page.waitForURL(/\/kids(\/home)?$/);

  // The child is done; the grown-up leaves kid mode with the grown-up PIN.
  await page.goto("/kids/home");
  await page.getByRole("button", { name: "All done" }).click();
  await page.waitForURL("**/kids");
  await page.getByRole("link", { name: "I’m a grown-up" }).click();
  await page.waitForURL("**/kids/grown-up");
  await page.getByLabel("Grown-up PIN", { exact: true }).fill(grownUpPin);
  await page.getByRole("button", { name: "Unlock" }).click();
  await page.waitForURL("**/family");

  // The print checks and the approval panel open with the PIN.
  await page.goto(`/books/${bookId}/preview`);
  await pageReady(page);
  if ((await page.getByRole("heading", { name: "Enter your grown-up PIN" }).count()) > 0) {
    await unlockGate(page);
    await page.waitForURL(`**/books/${bookId}/preview`);
  }
  const approval = page.getByRole("region", { name: "Grown-up approval" });
  await expect(approval).toBeVisible();
  await expect(approval.getByText("I’ve looked through all")).toBeVisible();

  // The box must be ticked first; the browser holds the form until it is.
  await approval.getByRole("button", { name: "Approve for print" }).click();
  await expect(page).toHaveURL(new RegExp(`/books/${bookId}/preview$`));
  await approval.getByRole("checkbox").check();
  await approval.getByRole("button", { name: "Approve for print" }).click();
  // The panel sends the format it checked (hardcover by default) and the Original art choice
  // (SS-131; no AI pages here, so none), and comes back to them.
  await page.waitForURL(new RegExp(`/books/${bookId}/preview\\?trim=hardcover_8_5x8_5&art=0&approved=1$`));
  await seeToast(page, "Approved for print.");
  await expect(approval.getByText("Approved for print.")).toBeVisible();
  await expect(approval.getByRole("button", { name: "Approve for print" })).toHaveCount(0);

  // The flipbook says so too.
  await page.goto(`/books/${bookId}/flipbook`);
  await expect(page.getByText("A grown-up approved your book.")).toBeVisible();
});
