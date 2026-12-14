import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page } from "@playwright/test";

// Shared E2E steps: parent sign-up with email verification (SS-60) and VPC
// with the local test verifier (SS-61). Synthetic data only.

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

export async function signUpAndVerify(page: Page, email: string) {
  await page.goto("/sign-up");
  await page.getByLabel("Your name").fill("E2E Parent");
  await page.getByLabel("Your email").fill(email);
  await page.getByLabel("Password").fill("synthetic-password-1234");
  // Cloudflare's Turnstile test site key passes on its own; wait for its token.
  await expect(page.locator('input[name="cf-turnstile-response"]')).toHaveValue(/.+/, { timeout: 60_000 });
  await page.getByRole("button", { name: "Create my account" }).click();
  await expect(page.getByRole("heading", { name: "Check your email" })).toBeVisible();

  let link: string | null = null;
  await expect.poll(() => (link = verificationLink(email)), { timeout: 20_000 }).not.toBeNull();
  await page.goto(link ?? "");
  await page.waitForURL("**/family**");
}

/** Give VPC with the local test verifier, starting from the family page. */
export async function giveConsent(page: Page) {
  await page.goto("/consent");
  await page.getByLabel("Mark me as verified for local testing").check();
  await page.getByLabel(/I have read the notice above/).check();
  await page.getByRole("button", { name: "Give consent" }).click();
  await page.waitForURL("**/family?consent=recorded");
}
