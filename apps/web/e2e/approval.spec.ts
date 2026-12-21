import { expect, test, type Page } from "@playwright/test";
import { giveConsent, grownUpPin, signUpAndVerify, unlockGate } from "./helpers";

// E2E: the parent approval gate (SS-96, docs/approval.md). A child makes a
// book in kid mode and sends it for approval from the flipbook; the parent
// leaves kid mode with the grown-up PIN, opens the book's print checks, ticks
// "I've looked through all the pages" and approves it for print. Synthetic
// data only.

const childPin = "2468"; // Tree, Fish, Star, Apple

async function addChild(page: Page, nickname: string) {
  await page.goto("/family/children");
  const form = page.getByRole("region", { name: "Add a child" });
  await form.getByLabel("First name or nickname").fill(nickname);
  await form.getByRole("radio", { name: /Junior/ }).check();
  await form.getByRole("radio", { name: "Fox" }).check();
  await form.getByLabel("PIN", { exact: true }).fill(childPin);
  await form.getByLabel("Type it again").fill(childPin);
  await form.getByRole("radio", { name: /^Off/ }).check();
  await form.getByRole("button", { name: "Add child" }).click();
  await page.waitForURL("**/family/children?added=1");
}

/** The child plans a Junior story with the first picture on each card, then makes 12 pages. Returns the book's ID. */
async function makeABook(page: Page): Promise<string> {
  await page.getByRole("button", { name: "Start a story" }).click();
  await page.waitForURL("**/books/*/plan");
  const bookId = new URL(page.url()).pathname.split("/")[2] ?? "";
  for (const choice of ["A little dragon", "A cave on a hill", "Gets lost", "Asks a friend for help", "A big party"]) {
    await page.getByRole("button", { name: choice }).click();
    await page.getByRole("button", { name: /^(Next: |See my story plan)/ }).click();
  }
  await page.getByRole("button", { name: /: 12 pages$/ }).click();
  await page.getByRole("button", { name: "Make my pages" }).click();
  await expect(page.getByRole("heading", { name: "Your 12 pages are ready" })).toBeVisible();
  return bookId;
}

test("a child sends a book for approval, and the parent approves it with the grown-up PIN", async ({ page }) => {
  await signUpAndVerify(page, `e2e-${crypto.randomUUID()}@example.test`);
  await giveConsent(page);
  await addChild(page, "Pip");

  // Kid mode: the child signs in with their pictures and makes a book.
  await page.goto("/family");
  await page.getByRole("button", { name: "Start kid mode" }).click();
  await page.waitForURL("**/kids");
  for (const name of ["Tree", "Fish", "Star", "Apple"]) await page.getByRole("button", { name, exact: true }).click();
  await page.getByRole("button", { name: "Open my books" }).click();
  await page.waitForURL("**/kids/home");
  const bookId = await makeABook(page);

  // The child sends it from the flipbook.
  await page.goto(`/books/${bookId}/flipbook`);
  await page.getByRole("button", { name: "Send for approval" }).click();
  await page.waitForURL(new RegExp(`/books/${bookId}/flipbook\\?sent=1$`));
  await expect(page.getByText("Sent! A grown-up will look at your book.")).toBeVisible();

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
  await expect(approval.getByText("Approved for print.")).toBeVisible();
  await expect(approval.getByRole("button", { name: "Approve for print" })).toHaveCount(0);

  // The flipbook says so too.
  await page.goto(`/books/${bookId}/flipbook`);
  await expect(page.getByText("A grown-up approved your book.")).toBeVisible();
});
