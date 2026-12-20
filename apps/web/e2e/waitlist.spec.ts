import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { contentSecurityPolicy, turnstileOrigin } from "../lib/security/csp";

// E2E for the parent-only waitlist on the landing page (SS-45): sign up,
// confirm from the emailed link (double opt-in), the link opened again, an
// expired link, a second sign-up for the same address (the form answers the
// same way), and leaving from the link in the email. It also audits the
// network: the landing page talks to our own origin and Turnstile only, and
// the confirm and leave pages to our own origin only. Emails go to the local
// outbox (.dev-outbox). Synthetic addresses only.

const appDir = join(__dirname, "..");
const outboxDir = join(appDir, ".dev-outbox");

/** The newest outbox message to `email` with this subject, or null. */
function latestEmail(email: string, subject: string): string | null {
  let files: string[];
  try {
    files = readdirSync(outboxDir).sort().reverse();
  } catch {
    return null;
  }
  for (const file of files) {
    const text = readFileSync(join(outboxDir, file), "utf8");
    if (text.startsWith(`To: ${email}\nSubject: ${subject}\n`)) return text;
  }
  return null;
}

function countEmails(email: string): number {
  try {
    return readdirSync(outboxDir).filter((file) => readFileSync(join(outboxDir, file), "utf8").startsWith(`To: ${email}\n`)).length;
  } catch {
    return 0;
  }
}

function linkIn(message: string, path: string): string {
  const link = message.match(new RegExp(`https?://\\S+${path}\\?token=\\S+`))?.[0];
  if (!link) throw new Error(`no ${path} link in the email`);
  return link;
}

/**
 * The message with each link token replaced by a fixed placeholder (SS-196).
 * Tokens are random base64url and can spell "kid" in any letter case, so word
 * checks run on this, never on the raw message. The same rule as
 * packages/db/test/access/emailCopy.ts.
 */
function withoutTokens(message: string): string {
  return message.replace(/([?&]token=)[^\s"'<>&]+/g, "$1TOKEN");
}

async function waitForEmail(email: string, subject: string, moreThan = 0): Promise<string> {
  await expect.poll(() => countEmails(email), { timeout: 20_000 }).toBeGreaterThan(moreThan);
  let message: string | null = null;
  await expect.poll(() => (message = latestEmail(email, subject)), { timeout: 20_000 }).not.toBeNull();
  return message ?? "";
}

/** Run one statement against the local D1 that `next dev` uses. Never a remote database. */
function localSql(sql: string): void {
  execFileSync("npx", ["wrangler", "d1", "execute", "DB", "--local", "--command", sql], {
    cwd: appDir,
    stdio: "pipe",
    env: { ...process.env, CI: "true", WRANGLER_SEND_METRICS: "false" },
  });
}

async function joinWaitlist(page: Page, email: string) {
  await page.goto("/");
  await page.getByLabel("Your email address").fill(email);
  await page.getByLabel("I’m 18 or older, and I’m a parent or legal guardian.").check();
  // Cloudflare's Turnstile test site key passes on its own; wait for its token.
  await expect(page.locator('input[name="cf-turnstile-response"]')).toHaveValue(/.+/, { timeout: 60_000 });
  await page.getByRole("button", { name: "Join the waitlist" }).click();
  await expect(page.getByRole("heading", { name: "Check your email to confirm" })).toBeVisible();
  await expect(page.getByTestId("waitlist-sent")).toContainText(email);
}

const confirmSubject = "Confirm your email for the Storybook Studio waitlist";

test("the landing page asks for a grown-up's email only, and loads nothing but our own origin and Turnstile", async ({ page }) => {
  const origin = "http://localhost:3000";
  const others = new Set<string>();
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.protocol.startsWith("http") && url.origin !== origin) others.add(url.origin);
  });
  const response = await page.goto("/");
  expect(response?.headers()["content-security-policy"]).toBe(contentSecurityPolicy({ turnstile: true, development: true }));
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("You’re the authors and illustrators. We’re the publisher.");
  await expect(page.locator('input[name="cf-turnstile-response"]')).toHaveValue(/.+/, { timeout: 60_000 });
  expect([...others]).toEqual([turnstileOrigin]);

  // The form's own fields: an email and the adult box. Nothing about a child, no name.
  const form = page.getByRole("form", { name: "Join the waitlist" });
  await expect(form.locator('input:not([type="hidden"])')).toHaveCount(2);
  await expect(form.getByLabel("Your email address")).toHaveAttribute("type", "email");
  await expect(form.getByRole("checkbox")).not.toBeChecked();
  await expect(page.getByRole("link", { name: "Privacy notice", exact: true })).toHaveAttribute("href", "/privacy");
  await expect(form.getByRole("link", { name: "privacy notice" })).toHaveAttribute("href", "/privacy#waitlist");
  // The sample books are drawings made for the page, and say so.
  await expect(page.getByText("Sample books, drawn for this page. Not real children’s work.")).toBeVisible();
  // No prices on the page (SS-46).
  await expect(page.locator("main")).not.toContainText(/[$€£]\s?\d/);
});

test("validation: errors are announced, linked to their fields, and nothing is sent", async ({ page }) => {
  const email = `waitlist-invalid-${Date.now()}@example.test`;
  await page.goto("/");
  await expect(page.locator('input[name="cf-turnstile-response"]')).toHaveValue(/.+/, { timeout: 60_000 });
  await page.getByLabel("Your email address").fill("parent@example");
  await page.getByRole("button", { name: "Join the waitlist" }).click();

  const summary = page.getByRole("alert").filter({ hasText: "Please fix two things" });
  await expect(summary).toBeFocused();
  await expect(page.getByLabel("Your email address")).toHaveAttribute("aria-invalid", "true");
  await expect(page.getByText("Enter an email address like name@example.com.")).toBeVisible();
  await expect(page.getByRole("checkbox")).toHaveAttribute("aria-invalid", "true");
  await expect(page.getByText("Tick the box to confirm. The waitlist is for adults only.")).toBeVisible();
  await summary.getByRole("link", { name: "Enter your email address" }).click();
  await expect(page.getByLabel("Your email address")).toBeFocused();

  // A good address without the adult box is still refused.
  await page.getByLabel("Your email address").fill(email);
  await page.getByRole("button", { name: "Join the waitlist" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Please fix one thing" })).toBeFocused();
  await expect(page.getByRole("heading", { name: "Check your email to confirm" })).toHaveCount(0);
  expect(countEmails(email)).toBe(0);
});

test("double opt-in: sign up, confirm from the email, open the link again, sign up again, then leave", async ({ page }) => {
  const email = `waitlist-${Date.now()}@example.test`;
  await joinWaitlist(page, email);

  const first = await waitForEmail(email, confirmSubject);
  expect(first).toContain("expires in 24 hours");
  const confirmLink = linkIn(first, "/waitlist/confirm");
  const copy = withoutTokens(first);
  expect(copy).not.toContain(new URL(confirmLink).searchParams.get("token") ?? "missing token");
  expect(copy).not.toMatch(/child|kid/i);

  // The confirm page: strict policy, our own origin only.
  const origin = "http://localhost:3000";
  const others = new Set<string>();
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.protocol.startsWith("http") && url.origin !== origin) others.add(url.origin);
  });
  const response = await page.goto(confirmLink);
  expect(response?.headers()["content-security-policy"]).toBe(contentSecurityPolicy({ turnstile: false, development: true }));
  await expect(page.getByRole("heading", { name: "You’re on the waitlist" })).toBeVisible();
  await expect(page.getByTestId("waitlist-confirmed")).toContainText(email);

  // The link works once: opening it again changes nothing.
  await page.goto(confirmLink);
  await expect(page.getByRole("heading", { name: "You’re already on the waitlist" })).toBeVisible();
  expect([...others]).toEqual([]);

  // The same address on the form again: the same answer as for a new address.
  await joinWaitlist(page, email);
  const note = await waitForEmail(email, "You’re already on the Storybook Studio waitlist", 1);
  expect(note).not.toContain("/waitlist/confirm");

  // Leaving: the link asks first, then deletes.
  const leaveLink = linkIn(note, "/waitlist/leave");
  const leaveResponse = await page.goto(leaveLink);
  expect(leaveResponse?.headers()["content-security-policy"]).toBe(contentSecurityPolicy({ turnstile: false, development: true }));
  await expect(page.getByRole("heading", { name: "Leave the waitlist?" })).toBeVisible();
  await expect(page.locator("main")).not.toContainText(email);
  await page.getByRole("button", { name: "Leave the waitlist" }).click();
  await expect(page.getByRole("heading", { name: "You’ve left the waitlist" })).toBeVisible();

  // The address is gone: both links are dead.
  await page.goto(leaveLink);
  await expect(page.getByRole("heading", { name: "This link no longer works" })).toBeVisible();
  await page.goto(confirmLink);
  await expect(page.getByRole("heading", { name: "This link doesn’t work" })).toBeVisible();
});

test("an expired link confirms nothing, and a made-up one says nothing", async ({ page }) => {
  const email = `waitlist-expired-${Date.now()}@example.test`;
  await joinWaitlist(page, email);
  const message = await waitForEmail(email, confirmSubject);
  const confirmLink = linkIn(message, "/waitlist/confirm");

  // Age the link past its 24 hours in the local database.
  localSql(`UPDATE waitlist_entry SET confirm_expires_at = 1 WHERE email = '${email}'`);
  await page.goto(confirmLink);
  await expect(page.getByRole("heading", { name: "This link has expired" })).toBeVisible();
  await expect(page.locator("main")).toContainText("You’re not on the waitlist yet.");
  await expect(page.locator("main")).not.toContainText(email);

  await page.goto("/waitlist/confirm?token=00000000-0000-4000-8000-000000000000.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA");
  await expect(page.getByRole("heading", { name: "This link doesn’t work" })).toBeVisible();
  await page.goto("/waitlist/leave");
  await expect(page.getByRole("heading", { name: "This link no longer works" })).toBeVisible();

  // A new sign-up sends a new link, which works.
  await joinWaitlist(page, email);
  await expect.poll(() => countEmails(email), { timeout: 20_000 }).toBe(2);
  await page.goto(linkIn(latestEmail(email, confirmSubject) ?? "", "/waitlist/confirm"));
  await expect(page.getByRole("heading", { name: "You’re on the waitlist" })).toBeVisible();
});
