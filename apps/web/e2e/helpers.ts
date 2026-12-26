import { randomInt } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page } from "@playwright/test";

// Shared E2E steps: parent sign-up with email verification (SS-60), the
// grown-up PIN (SS-65) and VPC with the local test verifier (SS-61).
// Synthetic data only.

export const password = "synthetic-password-1234";
export const grownUpPin = "3917";

const outboxDir = join(__dirname, "..", ".dev-outbox");

function verificationLink(email: string): string | null {
  let files: string[];
  try {
    files = readdirSync(outboxDir).sort().reverse();
  } catch {
    return null;
  }
  for (const file of files) {
    const text = readFileSync(join(outboxDir, file), "utf8");
    if (!text.startsWith(`To: ${email}\n`)) continue;
    const link = text.match(/https?:\/\/\S+/)?.[0];
    if (link) return link;
  }
  return null;
}

/**
 * A random client address for each signed-up parent (TEST-NET-2 and -3, RFC
 * 5737), so the suite's sign-ups don't share Better Auth's per-IP limit of 5
 * a minute: every spec signs up a fresh parent from the same machine. The
 * limit itself is unchanged and tested in packages/db.
 */
function nextClientAddress(): string {
  return `${randomInt(2) === 0 ? "198.51.100" : "203.0.113"}.${randomInt(1, 255)}`;
}

export async function signUpAndVerify(page: Page, email: string) {
  await page.setExtraHTTPHeaders({ "x-forwarded-for": nextClientAddress() });
  await page.goto("/sign-up");
  await page.getByLabel("Your name").fill("E2E Parent");
  await page.getByLabel("Your email").fill(email);
  await page.getByLabel("Password").fill(password);
  // Cloudflare's Turnstile test site key passes on its own; wait for its token.
  await expect(page.locator('input[name="cf-turnstile-response"]')).toHaveValue(/.+/, { timeout: 60_000 });
  await page.getByRole("button", { name: "Create my account" }).click();
  await expect(page.getByRole("heading", { name: "Check your email" })).toBeVisible();

  let link: string | null = null;
  await expect.poll(() => (link = verificationLink(email)), { timeout: 20_000 }).not.toBeNull();
  await page.goto(link ?? "");
  await page.waitForURL("**/family**");
}

/**
 * Wait until the page itself has replaced its loading screen (SS-236). Call it
 * before looking once at what is on a page (`count()`, `isVisible()`): right
 * after a navigation that may still be the loading screen.
 */
export async function pageReady(page: Page) {
  await expect(page.locator("[data-page-loading]")).toHaveCount(0);
}

/** A toast on show (SS-241). */
export function toast(page: Page, message: string) {
  return page.locator("[data-toast]").filter({ hasText: message });
}

/**
 * Wait for an action's toast, then close it, so the next one with the same
 * words isn't mistaken for it.
 */
export async function seeToast(page: Page, message: string) {
  await expect(toast(page, message)).toBeVisible();
  await toast(page, message).getByRole("button", { name: "Close this message" }).click();
  await expect(toast(page, message)).toHaveCount(0);
}

/** Set (or change) the grown-up PIN with the account password. Opens the approval gate on this device. */
export async function setGrownUpPin(page: Page, pin = grownUpPin) {
  await page.goto("/settings/grown-up-pin");
  await page.getByLabel("Your account password").fill(password);
  await page.getByLabel(/^(New PIN|PIN)$/).fill(pin);
  await page.getByLabel("Type it again").fill(pin);
  await page.getByRole("button", { name: "Save PIN" }).click();
  await expect(toast(page, "Your grown-up PIN is saved.").or(page.getByRole("heading", { name: "Your family’s bookshelf" }))).toBeVisible();
}

/**
 * Enter the grown-up PIN at the approval gate on the current page. A page can
 * show more than one gate (one per gated control); they all open the same
 * gate, so the first one does.
 */
export async function unlockGate(page: Page, pin = grownUpPin) {
  await page.getByLabel("Grown-up PIN", { exact: true }).first().fill(pin);
  await page.getByRole("button", { name: "Unlock", exact: true }).first().click();
}

/** Give VPC with the local test verifier, setting the grown-up PIN first if needed (SS-65). */
export async function giveConsent(page: Page) {
  await page.goto("/consent");
  await pageReady(page);
  if ((await page.getByRole("link", { name: "Set your grown-up PIN" }).count()) > 0) {
    await setGrownUpPin(page);
    await page.goto("/consent");
  }
  await pageReady(page);
  if ((await page.getByRole("heading", { name: "Enter your grown-up PIN" }).count()) > 0) {
    await unlockGate(page);
    await page.waitForURL("**/consent");
  }
  await page.getByLabel("Mark me as verified for testing").check();
  await page.getByLabel(/I have read the notice above/).check();
  await page.getByRole("button", { name: "Give consent" }).click();
  await seeToast(page, "Your consent is recorded.");
}

const childPin = "2468"; // Tree, Fish, Star, Apple

/** Add a Junior child with AI off and the PIN above. */
export async function addChild(page: Page, nickname: string) {
  await page.goto("/family/children?open=add");
  const form = page.getByRole("region", { name: "Add a child" });
  await form.getByLabel("First name or nickname").fill(nickname);
  await form.getByRole("radio", { name: /Junior/ }).check();
  await form.getByRole("radio", { name: "Fox" }).check();
  await form.getByLabel("PIN", { exact: true }).fill(childPin);
  await form.getByLabel("Type it again").fill(childPin);
  await form.getByRole("radio", { name: /^Off/ }).check();
  await form.getByRole("button", { name: "Add child" }).click();
  await seeToast(page, "Profile added.");
}

/** The child plans a Junior story with the first picture on each card, then makes 12 pages. Returns the book's ID. */
export async function makeABook(page: Page): Promise<string> {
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

/** Hand the device to the only child: kid mode, signed in with the secret pictures. */
export async function startKidMode(page: Page) {
  await page.goto("/family");
  await page.getByRole("button", { name: "Start kid mode" }).click();
  await page.waitForURL("**/kids");
  for (const name of ["Tree", "Fish", "Star", "Apple"]) await page.getByRole("button", { name, exact: true }).click();
  await page.getByRole("button", { name: "Open my books" }).click();
  await page.waitForURL("**/kids/home");
}

/** From kid mode: the child sends the book for approval, then the parent leaves kid mode and approves it. */
export async function sendAndApprove(page: Page, bookId: string) {
  await page.goto(`/books/${bookId}/flipbook`);
  await page.getByRole("button", { name: "Send for approval" }).click();
  await seeToast(page, "Sent! A grown-up will look at your book.");
  await page.goto("/kids/grown-up");
  await page.getByLabel("Grown-up PIN", { exact: true }).fill(grownUpPin);
  await page.getByRole("button", { name: "Unlock" }).click();
  await page.waitForURL("**/family");
  await page.goto(`/books/${bookId}/preview`);
  await pageReady(page);
  if ((await page.getByRole("heading", { name: "Enter your grown-up PIN" }).count()) > 0) {
    await unlockGate(page);
    await page.waitForURL(`**/books/${bookId}/preview`);
  }
  const approval = page.getByRole("region", { name: "Grown-up approval" });
  await approval.getByRole("checkbox").check();
  await approval.getByRole("button", { name: "Approve for print" }).click();
  await expect(approval.getByText("Approved for print.")).toBeVisible();
}
