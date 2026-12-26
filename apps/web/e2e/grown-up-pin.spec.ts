import { expect, test } from "@playwright/test";
import { giveConsent, grownUpPin, password, seeToast, setGrownUpPin, signUpAndVerify, unlockGate } from "./helpers";

// E2E: the grown-up PIN (SS-65). A parent sets it with their password, it
// gates consent changes and AI levels, a wrong PIN is refused, it is changed
// with the password (not the old PIN), and a child's PIN can't be the
// grown-up PIN. Synthetic data only.

test("the grown-up PIN gates consent and AI-level changes, and is changed with the password", async ({ page }) => {
  await signUpAndVerify(page, `e2e-${crypto.randomUUID()}@example.test`);

  // A weak PIN is refused.
  await page.goto("/settings/grown-up-pin");
  await page.getByLabel("Your account password").fill(password);
  await page.getByLabel("PIN", { exact: true }).fill("1234");
  await page.getByLabel("Type it again").fill("1234");
  await page.getByRole("button", { name: "Save PIN" }).click();
  await page.waitForURL("**/settings/grown-up-pin?error=weak_pin*");
  await expect(page.getByRole("alert").filter({ hasText: "too easy to guess" })).toBeVisible();

  await giveConsent(page);

  // A child can't get the grown-up PIN as their own.
  await page.goto("/family/children");
  const add = page.getByRole("region", { name: "Add a child" });
  await add.getByLabel("First name or nickname").fill("Pip");
  await add.getByRole("radio", { name: /Junior/ }).check();
  await add.getByRole("radio", { name: "Fox" }).check();
  await add.getByLabel("PIN", { exact: true }).fill(grownUpPin);
  await add.getByLabel("Type it again").fill(grownUpPin);
  await add.getByRole("radio", { name: /^Off/ }).check();
  await add.getByRole("button", { name: "Add child" }).click();
  await page.waitForURL("**/family/children?error=pin_conflict*");
  await add.getByLabel("First name or nickname").fill("Pip");
  await add.getByRole("radio", { name: /Junior/ }).check();
  await add.getByRole("radio", { name: "Fox" }).check();
  await add.getByLabel("PIN", { exact: true }).fill("2468");
  await add.getByLabel("Type it again").fill("2468");
  await add.getByRole("radio", { name: /^Off/ }).check();
  await add.getByRole("button", { name: "Add child" }).click();
  await seeToast(page, "Profile added.");

  // While the gate is open, the AI level can be changed.
  // On the child's own page (SS-232).
  await page.getByRole("link", { name: /Pip.*See details/ }).click();
  await expect(page.getByRole("heading", { name: "Pip", exact: true })).toBeVisible();
  const childPath = new URL(page.url()).pathname;
  await page.getByRole("radio", { name: /^Light/ }).check();
  await page.getByRole("button", { name: "Save AI level for Pip" }).click();
  await seeToast(page, "Saved.");
  await expect(page.getByText("Now: Light.")).toBeVisible();
  await page.getByRole("link", { name: "Back to your children" }).click();
  await expect(page.getByText(/AI help:\s*Light/)).toBeVisible();

  // Lock the gate: consent and AI levels need the PIN again.
  await page.goto("/settings/grown-up-pin");
  await page.getByRole("button", { name: "Lock now" }).click();
  await seeToast(page, "Grown-up choices are locked on this device.");
  await page.goto("/settings/consent");
  await expect(page.getByRole("heading", { name: "Enter your grown-up PIN" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Withdraw consent" })).toHaveCount(0);
  await expect(page.getByRole("region", { name: "Privacy and sharing" }).getByRole("button", { name: "Narration recording", exact: true })).toBeDisabled();

  await unlockGate(page, "2468");
  await page.waitForURL("**/settings/consent?pinError=wrong_pin");
  await expect(page.getByRole("alert").filter({ hasText: "isn’t your grown-up PIN" })).toBeVisible();
  await unlockGate(page);
  await page.waitForURL("**/settings/consent");
  await expect(page.getByRole("button", { name: "Withdraw consent" })).toBeVisible();

  // Change the PIN with the password; the old PIN stops working.
  await setGrownUpPin(page, "5082");
  await page.goto("/settings/grown-up-pin");
  await page.getByRole("button", { name: "Lock now" }).click();
  // Wait for the lock to land before leaving the page.
  await seeToast(page, "Grown-up choices are locked on this device.");
  await page.goto(childPath);
  await expect(page.getByRole("heading", { name: "Enter your grown-up PIN" }).first()).toBeVisible();
  await unlockGate(page);
  await page.waitForURL(`**${childPath}?pinError=wrong_pin`);
  await unlockGate(page, "5082");
  await page.waitForURL(`**${childPath}`);
  await expect(page.getByRole("button", { name: "Save AI level for Pip" })).toBeVisible();
});

test("the grown-up PIN screens are for signed-in parents only", async ({ page }) => {
  await page.goto("/settings/grown-up-pin");
  await page.waitForURL("**/sign-in");
  await page.goto("/kids/grown-up");
  await page.waitForURL("**/kids");
});
