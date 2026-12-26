import { expect, test, type Browser, type Page } from "@playwright/test";
import { contentSecurityPolicy } from "../lib/security/csp";
import { addChild, giveConsent, makeABook, pageReady, sendAndApprove, signUpAndVerify, startKidMode, unlockGate } from "./helpers";
import { collectViolations, settle, startAudit, thirdParty } from "./networkAudit";

// E2E: private family share links (SS-103, docs/share-links.md). A parent
// turns the share_links consent on, makes a link to an approved book with the
// grown-up PIN, someone with no account opens it in a browser of their own,
// and the parent turns it off. The shared page gets the child screens' network
// audit (docs/network-audit.md). The `family-share-links` flag is on in the
// local flag store only (local-flags.mjs). Synthetic data only.

const strictPolicy = contentSecurityPolicy({ turnstile: false, development: true });
const guestBrowser = "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36";
const brokenLink = "This link doesn’t work";

async function setShareConsent(page: Page, on: boolean) {
  await page.goto("/settings/consent");
  await pageReady(page);
  if ((await page.getByRole("heading", { name: "Enter your grown-up PIN" }).count()) > 0) {
    await unlockGate(page);
    await page.waitForURL("**/settings/consent");
  }
  const toggle = page.getByRole("button", { name: "Private family share links" });
  await expect(toggle).toHaveAttribute("aria-pressed", String(!on));
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-pressed", String(on));
  // The switch moves before the save ends (SS-242).
  await expect(page.getByText("Saved.", { exact: true })).toBeVisible();
}

/** Make a link on the book's share page and return its full address. */
async function makeLink(page: Page, bookId: string): Promise<string> {
  await page.goto(`/books/${bookId}/share`);
  await pageReady(page);
  if ((await page.getByRole("heading", { name: "Enter your grown-up PIN" }).count()) > 0) {
    await unlockGate(page);
    await page.waitForURL(`**/books/${bookId}/share`);
  }
  await page.getByRole("checkbox", { name: /no characters, logos or artwork/ }).check();
  await page.getByRole("button", { name: "Make a link for 7 days" }).click();
  const link = page.getByLabel("Link to send");
  await expect(link).toHaveValue(/^http:\/\/localhost:3000\/share\/[A-Za-z0-9_-]{43}$/);
  return link.inputValue();
}

/** Someone else's browser: no session, no cookies. */
async function visitor(browser: Browser) {
  // Not the test browser's own "HeadlessChrome", which the view log counts as a bot.
  const context = await browser.newContext({ userAgent: guestBrowser });
  return { context, page: await context.newPage() };
}

test("a parent shares an approved book by link, and turns the link off", async ({ page, browser }) => {
  await signUpAndVerify(page, `e2e-${crypto.randomUUID()}@example.test`);
  await giveConsent(page);
  await addChild(page, "Pip");
  await startKidMode(page);
  const bookId = await makeABook(page);
  await page.goto(`/books/${bookId}/pages/1`);
  await page.getByRole("textbox", { name: "Words for this page" }).click();
  // The words save by themselves (a server action) a moment after typing.
  const saved = page.waitForResponse((r) => r.request().method() === "POST" && new URL(r.url()).pathname === `/books/${bookId}/pages/1` && (r.request().postData() ?? "").includes("The dragon went home."));
  await page.keyboard.type("The dragon went home.");
  // Not `finished()`: it can wait forever on a server action's streamed answer.
  await saved;
  await expect(async () => {
    await page.goto(`/books/${bookId}/flipbook`);
    await expect(page.getByText("The dragon went home.")).toBeVisible({ timeout: 3_000 });
  }).toPass({ timeout: 30_000 });

  // A child never reaches the share page.
  await page.goto(`/books/${bookId}/share`);
  await page.waitForURL(/\/kids(\/home)?$/);
  await sendAndApprove(page, bookId);

  // Sharing has its own consent, off until the parent turns it on.
  await page.getByRole("link", { name: "See this book’s links" }).click();
  await page.waitForURL(`**/books/${bookId}/share`);
  await expect(page.getByText("Private family share links are off.")).toBeVisible();
  await expect(page.getByRole("button", { name: /^Make a link/ })).toHaveCount(0);
  await setShareConsent(page, true);

  const link = await makeLink(page, bookId);
  // One PIN, one link: the next one asks for the PIN again. The link is shown once.
  await page.getByRole("button", { name: "Done" }).click();
  await expect(page.getByRole("heading", { name: "Enter your grown-up PIN" })).toBeVisible();
  await page.reload();
  await pageReady(page);
  expect(await page.content()).not.toContain(new URL(link).pathname);
  await expect(page.getByText(/^Works until /)).toBeVisible();

  // Someone with no account opens it.
  const guest = await visitor(browser);
  const audit = startAudit(guest.page);
  audit.recording = true;
  audit.screen = "/share/[token]";
  const violations = await collectViolations(guest.page, audit);
  const response = await guest.page.goto(link);
  expect(response?.status()).toBe(200);
  await expect(guest.page.getByText("The dragon went home.")).toBeVisible();
  await expect(guest.page.getByText("Story and art by Pip")).toBeVisible();
  await guest.page.getByRole("button", { name: "Next pages" }).click();
  await settle(guest.page, audit);
  // Never indexed, never cached, its address never passed on, and no cookie.
  const headers = response!.headers();
  expect(headers["x-robots-tag"]).toContain("noindex");
  expect(headers["referrer-policy"]).toBe("no-referrer");
  expect(headers["cache-control"]).toContain("no-store");
  await expect(guest.page.locator('meta[name="robots"]')).toHaveAttribute("content", /noindex/);
  expect(await guest.context.cookies()).toEqual([]);
  // The network audit: first-party requests only, under the strict child policy.
  expect(audit.requests.length).toBeGreaterThan(3);
  expect(thirdParty(audit, new URL(link).origin)).toEqual([]);
  for (const document of audit.documents) expect(document.csp).toBe(strictPolicy);
  expect(violations).toEqual([]);
  // View-only: nothing to change, and the link opens nothing else.
  expect(await guest.page.locator("form, textarea, input, [contenteditable=true], main a").count()).toBe(0);
  await guest.page.setViewportSize({ width: 390, height: 780 });
  await guest.page.reload();
  await expect(guest.page.getByRole("button", { name: "Next page", exact: true })).toBeVisible();
  expect(await guest.page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  // Without a session the book's own page sends them to kid sign-in.
  await guest.page.goto(`/books/${bookId}/read`);
  await guest.page.waitForURL("**/kids");
  await expect(guest.page.getByText("The dragon went home.")).toHaveCount(0);

  // The page's own refresh for new picture URLs isn't another view (SS-105).
  await guest.page.goto(link);
  const refreshed = await guest.page.evaluate(async () => (await fetch(location.href, { headers: { RSC: "1" } })).status);
  expect(refreshed).toBe(200);
  // The parent sees how often it was opened (first, reload, again) and on what kind of device, here and on the dashboard.
  await page.reload();
  await expect(page.getByText("Opened 3 times")).toBeVisible();
  await expect(page.getByRole("list", { name: "Latest opens" })).toContainText("Phone, Chrome");
  await page.goto("/settings/privacy");
  await expect(page.getByRole("heading", { name: "Private share links that are on" })).toBeVisible();
  await expect(page.getByText("Opened 3 times")).toBeVisible();
  await page.goto(`/books/${bookId}/share`);

  // The parent turns it off, with no PIN: it stops at once.
  await page.getByRole("button", { name: /^Turn off the link/ }).click();
  await expect(page.getByText("That link is off.")).toBeVisible();
  expect((await guest.page.goto(link))?.status()).toBe(404);
  await expect(guest.page.getByRole("heading", { name: brokenLink })).toBeVisible();
  expect((await guest.page.goto(`/share/${"A".repeat(43)}`))?.status()).toBe(404);
  await expect(guest.page.getByRole("heading", { name: brokenLink })).toBeVisible();

  // Turning the consent off ends every link, and turning it on again brings none back.
  const second = await makeLink(page, bookId);
  expect((await guest.page.goto(second))?.status()).toBe(200);
  await setShareConsent(page, false);
  expect((await guest.page.goto(second))?.status()).toBe(404);
  await setShareConsent(page, true);
  expect((await guest.page.goto(second))?.status()).toBe(404);
  await guest.context.close();
});
