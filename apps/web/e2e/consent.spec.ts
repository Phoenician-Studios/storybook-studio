import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";

// E2E: verifiable parental consent (SS-61). A new parent signs up, verifies
// their email, reads the direct notice, gives consent with the local test
// verifier, sees the consent record, turns a separate-consent toggle on
// (SS-62) and withdraws consent. Synthetic data only.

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

async function signUpAndVerify(page: Page, email: string) {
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

test("a parent reads the notice, gives consent, sees the record and withdraws it", async ({ page }) => {
  const email = `e2e-${crypto.randomUUID()}@example.test`;
  await signUpAndVerify(page, email);

  // Before consent: the family area points to the notice.
  await expect(page.getByRole("heading", { name: "Next: verify you’re a parent" })).toBeVisible();
  await page.getByRole("link", { name: "Read the notice" }).click();
  await page.waitForURL("**/consent");

  // The direct notice comes before the consent form.
  const notice = page.getByRole("heading", { name: /Notice to parents/ });
  const submit = page.getByRole("button", { name: "Give consent" });
  await expect(notice).toBeVisible();
  const noticeBox = await notice.boundingBox();
  const submitBox = await submit.boundingBox();
  expect(noticeBox && submitBox && noticeBox.y < submitBox.y).toBe(true);
  await expect(page.getByText("Notice version: direct-notice-")).toBeVisible();

  // Consent needs both the verification and the agreement.
  await page.getByLabel("Mark me as verified for local testing").check();
  await page.getByLabel(/I have read the notice above/).check();
  await submit.click();
  await page.waitForURL("**/family?consent=recorded");
  await expect(page.getByText("Your consent is recorded.")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Next: verify you’re a parent" })).toHaveCount(0);

  // The consent record: method, time and notice version.
  await page.getByRole("link", { name: "Your consent record" }).click();
  await page.waitForURL("**/settings/consent");
  await expect(page.getByText("Local test check (development only, not a real verification)").first()).toBeVisible();
  await expect(page.getByText(/^direct-notice-/)).toBeVisible();
  await expect(page.getByText("Parental consent: given")).toBeVisible();

  // Separate-consent toggles (SS-62): one per non-integral purpose, all off.
  const privacy = page.getByRole("region", { name: "Privacy and sharing" });
  await expect(privacy.getByRole("button", { pressed: true })).toHaveCount(0);
  const narration = privacy.getByRole("button", { name: "Narration recording", exact: true });
  await expect(narration).toHaveAttribute("aria-pressed", "false");
  await narration.click();
  await page.waitForURL("**/settings/consent?saved=1*");
  await expect(privacy.getByRole("button", { name: "Narration recording", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(privacy.getByRole("button", { pressed: true })).toHaveCount(1);
  await expect(page.getByText("Narration recording: given")).toBeVisible();

  // Withdraw consent.
  await page.getByLabel("I want to withdraw my consent").check();
  await page.getByRole("button", { name: "Withdraw consent" }).click();
  await page.waitForURL("**/settings/consent?revoked=1");
  await expect(page.getByText(/Consent withdrawn\. We’ve stopped/)).toBeVisible();
  await expect(page.getByText("Not given.", { exact: false })).toBeVisible();
  await expect(page.getByText("Parental consent: withdrawn")).toBeVisible();
  // Withdrawing VPC turns the toggles off with it.
  await expect(page.getByText("Narration recording: withdrawn")).toBeVisible();
  await expect(privacy.getByRole("button", { pressed: true })).toHaveCount(0);

  // The family area asks for consent again.
  await page.goto("/family");
  await expect(page.getByRole("heading", { name: "Next: verify you’re a parent" })).toBeVisible();
});

test("the consent pages are for signed-in parents only", async ({ page }) => {
  for (const path of ["/consent", "/settings/consent"]) {
    await page.goto(path);
    await page.waitForURL("**/sign-in");
  }
});
