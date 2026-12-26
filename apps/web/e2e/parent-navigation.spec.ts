import { expect, test } from "@playwright/test";
import { addChild, giveConsent, pageReady, signUpAndVerify, unlockGate } from "./helpers";

// E2E: finding the way around the parent area (SS-216). Every section is one
// click away, a parent can leave the planner, buttons say they can be pressed,
// and nothing scrolls sideways on a phone. Synthetic data only.

test("a parent can reach every section, add a child and get back from the planner", async ({ page }) => {
  await signUpAndVerify(page, `e2e-${crypto.randomUUID()}@example.test`);
  await giveConsent(page);
  const nav = page.getByRole("navigation", { name: "Parent" });

  await page.goto("/family");
  await expect(nav.getByRole("link", { name: "Bookshelf" })).toHaveAttribute("aria-current", "page");
  await page.getByRole("link", { name: "Add a child" }).click();
  await expect(nav.getByRole("link", { name: "Children" })).toHaveAttribute("aria-current", "page");
  await addChild(page, "Pip");
  await page.getByRole("link", { name: "Back to your bookshelf" }).click();
  await expect(page.getByRole("region", { name: "Children" }).getByText("Pip")).toBeVisible();

  await nav.getByRole("link", { name: "Settings" }).click();
  await page.waitForURL("**/settings/privacy");
  await page.getByRole("navigation", { name: "Settings sections" }).getByRole("link", { name: "Your grown-up PIN" }).click();
  await page.waitForURL("**/settings/grown-up-pin");
  await nav.getByRole("link", { name: "Bookshelf" }).click();
  await page.waitForURL("**/family");

  const write = page.getByRole("button", { name: "Write a book for your child" });
  expect(await write.evaluate((el) => getComputedStyle(el).cursor)).toBe("pointer");
  await write.click();
  await page.waitForURL("**/books/*/plan");
  const bookId = new URL(page.url()).pathname.split("/")[2] ?? "";

  // Inside the book, every part is one click away and the app's menu stays (SS-243).
  const book = page.getByRole("navigation", { name: "This book" });
  for (const [part, path, heading] of [
    ["Pages", "pages/1", "No pages yet"],
    ["Cover", "cover", null],
    ["Preview", "flipbook", null],
    ["Checks", "preview", "Print checks"],
    ["People", "people", null],
    ["Plan", "plan", null],
  ] as const) {
    await book.getByRole("link", { name: part }).click();
    await page.waitForURL(`**/books/${bookId}/${path}`);
    await pageReady(page);
    await expect(book.getByRole("link", { name: part })).toHaveAttribute("aria-current", "page");
    if (heading) await expect(page.getByRole("heading", { name: heading })).toBeVisible();
    await expect(nav.getByRole("link")).toHaveText(["Bookshelf", "Children", "Settings", "Kid mode"]);
  }
  await nav.getByRole("link", { name: "Bookshelf" }).click();
  await page.waitForURL("**/family");
  await expect(page.getByRole("link", { name: "Plan it" })).toBeVisible();

  // The cover opens the book: its plan, until it has pages (SS-229).
  const cover = page.getByRole("link", { name: "Untitled story", exact: true });
  expect(await cover.evaluate((el) => getComputedStyle(el).cursor)).toBe("pointer");
  await cover.click();
  await page.waitForURL(`**/books/${bookId}/plan`);

  // A title typed on the cover names the book on the bookshelf (SS-219).
  await page.goto(`/books/${bookId}/cover`);
  await page.getByLabel("Title", { exact: true }).fill("Synthetic Cave Story");
  await expect(page.getByText("Saved", { exact: true }).first()).toBeVisible();
  await page.goto("/family");
  await expect(page.getByText("Synthetic Cave Story").first()).toBeVisible();
  await expect(page.getByText("Untitled story")).toHaveCount(0);

  // Deleting it asks first, and it is gone from the shelf and by its address (SS-230).
  await page.getByRole("link", { name: "Delete Synthetic Cave Story" }).click();
  await expect(page.getByRole("heading", { name: "Delete “Synthetic Cave Story”?" })).toBeVisible();
  await pageReady(page);
  if ((await page.getByRole("heading", { name: "Enter your grown-up PIN" }).count()) > 0) await unlockGate(page);
  await page.getByLabel(/I want to delete/).check();
  await page.getByRole("button", { name: "Delete this book" }).click();
  await page.waitForURL("**/family?bookDeleted=1");
  await expect(page.getByText("That book is deleted.")).toBeVisible();
  await expect(page.getByText("Synthetic Cave Story")).toHaveCount(0);
  // The loading screen is sent before the page knows the book is gone, so this is words, not a 404 status (SS-236).
  await page.goto(`/books/${bookId}/plan`);
  await expect(page.getByRole("heading", { name: "Page not found" })).toBeVisible();

  // On a tablet the settings menu narrows the page, so the banner's text keeps the room, not its drawing (SS-220).
  await page.setViewportSize({ width: 768, height: 1024 });
  await page.goto("/settings/consent");
  await pageReady(page);
  await expect(page.getByRole("button", { name: "Sign out" })).toBeInViewport({ ratio: 1 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  const heading = page.getByRole("heading", { name: "Your consent", exact: true });
  expect((await heading.locator("xpath=..").boundingBox())?.width).toBeGreaterThan(300);

  // A second book, for the book's menu on a phone.
  await page.goto("/family");
  await page.getByRole("button", { name: "Write a book for your child" }).click();
  await page.waitForURL("**/books/*/plan");
  const keptId = new URL(page.url()).pathname.split("/")[2] ?? "";

  await page.setViewportSize({ width: 360, height: 740 });
  // The sections stay in reach at the bottom of a long page (SS-243).
  await page.goto("/family");
  await pageReady(page);
  await page.evaluate(() => scrollTo(0, document.body.scrollHeight));
  await expect(nav.getByRole("link", { name: "Settings" })).toBeInViewport({ ratio: 1 });
  for (const path of [`/books/${keptId}/plan`, `/books/${keptId}/cover`, `/books/${keptId}/people`, "/family", "/family/children", "/settings/privacy", "/settings/consent", "/settings/grown-up-pin"]) {
    await page.goto(path);
    await pageReady(page);
    // Fonts differ per device, so leave room: the text is made wider than ours.
    await page.addStyleTag({ content: "* { letter-spacing: 0.08em !important; }" });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), path).toBe(true);
  }
});
