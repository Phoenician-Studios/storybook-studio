import { expect, test } from "@playwright/test";
import { setGrownUpPin, signUpAndVerify } from "./helpers";

// E2E: verifiable parental consent (SS-61). A new parent signs up, verifies
// their email, reads the direct notice, gives consent with the local test
// verifier, sees the consent record, turns a separate-consent toggle on
// (SS-62) and withdraws consent. Changing consent needs the grown-up PIN
// (SS-65), set first. Synthetic data only.

test("a parent reads the notice, gives consent, sees the record and withdraws it", async ({ page }) => {
  const email = `e2e-${crypto.randomUUID()}@example.test`;
  await signUpAndVerify(page, email);

  // First the grown-up PIN (set-up step 2), then the notice.
  await expect(page.getByRole("heading", { name: "Next: set your grown-up PIN" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Next: verify you’re a parent" })).toHaveCount(0);
  await setGrownUpPin(page);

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
  await page.getByLabel("Mark me as verified for testing").check();
  await page.getByLabel(/I have read the notice above/).check();
  await submit.click();
  await page.waitForURL("**/family?consent=recorded");
  await expect(page.getByText("Your consent is recorded.")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Next: verify you’re a parent" })).toHaveCount(0);

  // The consent record: method, time and notice version.
  await page.getByRole("navigation", { name: "Parent" }).getByRole("link", { name: "Settings" }).click();
  await page.getByRole("navigation", { name: "Settings sections" }).getByRole("link", { name: "Your consent record" }).click();
  await page.waitForURL("**/settings/consent");
  await expect(page.getByText("Test check (not a real verification)").first()).toBeVisible();
  await expect(page.getByText(/^direct-notice-/)).toBeVisible();
  await expect(page.getByText("Parental consent: given")).toBeVisible();

  // Separate-consent toggles (SS-62): one per non-integral purpose, all off.
  const privacy = page.getByRole("region", { name: "Privacy and sharing" });
  await expect(privacy.getByRole("button", { pressed: true })).toHaveCount(0);
  const narration = privacy.getByRole("button", { name: "Narration recording", exact: true });
  await expect(narration).toHaveAttribute("aria-pressed", "false");
  await narration.click();
  await expect(privacy.getByText("Saved.", { exact: true })).toBeVisible();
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
