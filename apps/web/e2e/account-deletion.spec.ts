import { expect, test } from "@playwright/test";
import { giveConsent, pageReady, password, seeToast, signUpAndVerify, unlockGate } from "./helpers";

// E2E: deleting the whole account from the privacy dashboard (SS-165). No
// form without the grown-up PIN; a wrong password deletes nothing; with the
// PIN and the password the account, the child and the sign-in are gone, and
// the parent lands signed out on a page that says what we keep. Synthetic
// data only.

test("a parent deletes the whole account behind the grown-up PIN and the password", async ({ page }) => {
  const email = `e2e-${crypto.randomUUID()}@example.test`;
  await signUpAndVerify(page, email);
  await giveConsent(page);

  await page.goto("/family/children");
  const add = page.getByRole("region", { name: "Add a child" });
  await add.getByLabel("First name or nickname").fill("Wren");
  await add.getByRole("radio", { name: /Junior/ }).check();
  await add.getByRole("radio", { name: "Fox" }).check();
  await add.getByLabel("PIN", { exact: true }).fill("2468");
  await add.getByLabel("Type it again").fill("2468");
  await add.getByRole("radio", { name: /^Off/ }).check();
  await add.getByRole("button", { name: "Add child" }).click();
  await seeToast(page, "Profile added.");

  // Locked gate: no account deletion form.
  await page.goto("/settings/grown-up-pin");
  await page.getByRole("button", { name: "Lock now" }).click();
  await seeToast(page, "Grown-up choices are locked on this device.");
  await page.goto("/settings/privacy");
  await pageReady(page);
  const section = page.getByRole("region", { name: "Delete the whole account" });
  await expect(section.getByRole("button", { name: "Delete the whole account" })).toHaveCount(0);
  await expect(section.getByText("Enter your grown-up PIN above to delete the account.")).toBeVisible();
  await expect(section.getByText(/7 years after the order/)).toBeVisible();
  await unlockGate(page);
  await page.waitForURL("**/settings/privacy");

  // A wrong password deletes nothing.
  await section.getByLabel("Your account password").fill("not-the-password-0000");
  await section.getByLabel(/I want to delete the whole account/).check();
  await section.getByRole("button", { name: "Delete the whole account" }).click();
  await page.waitForURL("**/settings/privacy?accountError=wrong_password*");
  await expect(section.getByText("That isn’t your account password. Try again.")).toBeVisible();
  await expect(page.getByRole("region", { name: "Wren", exact: true })).toBeVisible();

  // The right password: everything goes, and the browser is signed out.
  await section.getByLabel("Your account password").fill(password);
  await section.getByLabel(/I want to delete the whole account/).check();
  await section.getByRole("button", { name: "Delete the whole account" }).click();
  await page.waitForURL("**/account-deleted");
  await expect(page.getByRole("heading", { name: "Your account is deleted" })).toBeVisible();
  await expect(page.getByText(/consent records/).first()).toBeVisible();

  await page.goto("/settings/privacy");
  await page.waitForURL("**/sign-in**");

  // The account can't sign in again.
  await page.getByLabel("Your email").fill(email);
  await page.getByLabel("Password").fill(password);
  await expect(page.locator('input[name="cf-turnstile-response"]')).toHaveValue(/.+/, { timeout: 60_000 });
  await page.getByRole("button", { name: /Sign in/ }).click();
  await expect(page.getByRole("alert").filter({ hasText: /./ })).toBeVisible();
  await expect(page).toHaveURL(/\/sign-in/);
});
