import { execFileSync } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { contentSecurityPolicy, turnstileOrigin } from "../lib/security/csp";

// E2E for the landing page and the waitlist while the form is switched off
// (SS-213): the landing page has no form and sends visitors to /sign-in, and
// the links in emails already sent keep working: confirm, the same link again,
// an expired one, and leaving. It also audits the network: the landing page
// and the link pages talk to our own origin only. The entries are written
// straight to the local D1, because nobody can join through the page. The
// form's own E2E flow (SS-45) is in git history: bring it back with the form.
// Synthetic addresses only.

const appDir = join(__dirname, "..");
const origin = "http://localhost:3000";

/** Run one statement against the local D1 that `next dev` uses. Never a remote database. */
function localSql(sql: string): void {
  execFileSync("npx", ["wrangler", "d1", "execute", "DB", "--local", "--command", sql], {
    cwd: appDir,
    stdio: "pipe",
    env: { ...process.env, CI: "true", WRANGLER_SEND_METRICS: "false" },
  });
}

/** Origins other than our own that the page asks for. */
function otherOrigins(page: Page): Set<string> {
  const others = new Set<string>();
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.protocol.startsWith("http") && url.origin !== origin) others.add(url.origin);
  });
  return others;
}

/** An unconfirmed entry, as the form used to make it, and the links its email carried. */
function seedEntry(email: string, confirmExpiresAt: number): { confirmLink: string; leaveLink: string } {
  const id = randomUUID();
  const secret = () => randomBytes(32).toString("base64url");
  const hash = (value: string) => createHash("sha256").update(value).digest("hex");
  const [confirm, leave, now] = [secret(), secret(), Date.now()];
  localSql(
    `INSERT INTO waitlist_entry (id, email, adult_attested_at, created_at, confirm_token_hash, confirm_expires_at, leave_token_hash, emails_sent, email_window_started_at) ` +
      `VALUES ('${id}', '${email}', ${now}, ${now}, '${hash(confirm)}', ${confirmExpiresAt}, '${hash(leave)}', 1, ${now})`,
  );
  return { confirmLink: `/waitlist/confirm?token=${id}.${confirm}`, leaveLink: `/waitlist/leave?token=${id}.${leave}` };
}

test("the landing page has no waitlist form, loads only our own origin, and its buttons lead to sign-in and registration", async ({ page }) => {
  const others = otherOrigins(page);
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("You’re the authors and illustrators. We’re the publisher.");
  await expect(page.locator("form")).toHaveCount(0);
  await expect(page.locator("body")).not.toContainText(/waitlist/i);
  await expect(page.getByRole("link", { name: "Privacy notice", exact: true })).toHaveAttribute("href", "/privacy");
  // The sample books are drawings made for the page, and say so.
  await expect(page.getByText("Sample books, drawn for this page. Not real children’s work.")).toBeVisible();
  // No prices on the page (SS-46).
  await expect(page.locator("main")).not.toContainText(/[$€£]\s?\d/);
  expect([...others]).toEqual([]);

  await expect(page.getByRole("link", { name: "Sign in", exact: true })).toHaveAttribute("href", "/sign-in");
  const signIn = page.waitForResponse((r) => new URL(r.url()).pathname === "/sign-in" && r.request().isNavigationRequest());
  await page.getByRole("link", { name: "Get started" }).click();
  expect((await signIn).headers()["content-security-policy"]).toBe(contentSecurityPolicy({ turnstile: true, development: true }));
  await expect(page.getByRole("heading", { name: "Welcome back" })).toBeVisible();
  // Turnstile only: no Google script, frame or image, whether or not Google sign-in is configured.
  await expect(page.locator('input[name="cf-turnstile-response"]')).toHaveValue(/.+/, { timeout: 60_000 });
  expect([...others]).toEqual([turnstileOrigin]);
  await page.getByRole("link", { name: "Set up your family" }).click();
  await expect(page.getByRole("heading", { name: "Set up your family" })).toBeVisible();
});

test("links already sent still work: confirm, open it again, then leave", async ({ page }) => {
  const email = `waitlist-${Date.now()}@example.test`;
  const { confirmLink, leaveLink } = seedEntry(email, Date.now() + 60 * 60 * 1000);
  const others = otherOrigins(page);

  const response = await page.goto(confirmLink);
  expect(response?.headers()["content-security-policy"]).toBe(contentSecurityPolicy({ turnstile: false, development: true }));
  await expect(page.getByRole("heading", { name: "You’re on the waitlist" })).toBeVisible();
  await expect(page.getByTestId("waitlist-confirmed")).toContainText(email);

  // The link works once: opening it again changes nothing.
  await page.goto(confirmLink);
  await expect(page.getByRole("heading", { name: "You’re already on the waitlist" })).toBeVisible();

  // Leaving: the link asks first, then deletes.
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
  expect([...others]).toEqual([]);
});

test("an expired link confirms nothing and offers sign-in, and a made-up one says nothing", async ({ page }) => {
  const email = `waitlist-expired-${Date.now()}@example.test`;
  await page.goto(seedEntry(email, 1).confirmLink);
  await expect(page.getByRole("heading", { name: "This link has expired" })).toBeVisible();
  await expect(page.locator("main")).toContainText("it’s closed for now");
  await expect(page.locator("main").getByRole("link", { name: "Sign in" })).toHaveAttribute("href", "/sign-in");
  await expect(page.locator("main")).not.toContainText(email);

  await page.goto("/waitlist/confirm?token=00000000-0000-4000-8000-000000000000.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA");
  await expect(page.getByRole("heading", { name: "This link doesn’t work" })).toBeVisible();
  await page.goto("/waitlist/leave");
  await expect(page.getByRole("heading", { name: "This link no longer works" })).toBeVisible();
});
