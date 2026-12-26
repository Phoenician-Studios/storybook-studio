import { expect, test } from "@playwright/test";
import { giveConsent, seeToast, signUpAndVerify, unlockGate } from "./helpers";

// Our own form errors (SS-224): a message beside each field that needs
// fixing, and the page goes to the first one. Synthetic data only.

test.use({ viewport: { width: 1100, height: 700 } });

test("a form that isn't ready says what to fix and goes there", async ({ page }) => {
  await page.goto("/sign-up");
  const name = page.locator("#name");
  await expect(page.locator('input[name="cf-turnstile-response"]')).toHaveValue(/.+/, { timeout: 60_000 });
  await page.locator("#password").fill("short");
  await page.getByRole("button", { name: "Create my account" }).click();
  await expect(name).toBeFocused();
  await expect(name).toHaveAccessibleDescription("Enter your name.");
  await expect(name).toHaveAccessibleName("Your name");
  await expect(page.locator(".field-error")).toHaveText(["Enter your name.", "Enter your email address.", "Use at least 12 characters. You have 5 so far."]);

  await signUpAndVerify(page, `form-errors-${Date.now()}@example.test`);
  await giveConsent(page);

  // From the button at the bottom of a long form, up to the first field.
  await page.goto("/family/children");
  const form = page.getByRole("region", { name: "Add a child" });
  await form.getByRole("button", { name: "Add child" }).click();
  await expect(form.locator("input[name=nickname]")).toBeFocused();
  await expect(form.locator("input[name=nickname]")).toBeInViewport();
  await expect(form.getByText("Enter a first name or nickname.")).toBeInViewport();
  await expect(form.getByText("Pick an avatar.")).toBeVisible();

  // With only a choice missing, to the message above the choices.
  await form.locator("input[name=nickname]").fill("Pip");
  await form.getByRole("radio", { name: /Explorer/ }).check();
  await form.locator("input[name=pin]").fill("2468");
  await form.locator("input[name=pinConfirm]").fill("2468");
  await form.getByRole("button", { name: "Add child" }).click();
  await expect(form.locator(".field-error")).toHaveText(["Pick an avatar."]);
  await expect(form.getByText("Pick an avatar.")).toBeInViewport();

  // An error only the server can find is gone to as well.
  await form.getByRole("radio", { name: "Owl" }).check();
  await form.locator("input[name=pin]").fill("3917");
  await form.locator("input[name=pinConfirm]").fill("3917");
  await form.getByRole("button", { name: "Add child" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "That’s your grown-up PIN" })).toBeInViewport();
});

test("a wrong PIN twice in a row is shown both times", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 560 });
  await signUpAndVerify(page, `form-errors-pin-${Date.now()}@example.test`);
  await giveConsent(page);
  await page.goto("/settings/grown-up-pin");
  await page.getByRole("button", { name: "Lock now" }).click();
  await seeToast(page, "Grown-up choices are locked on this device.");
  await page.goto("/settings/consent");
  const wrong = page.getByRole("alert").filter({ hasText: "isn’t your grown-up PIN" });
  for (let i = 0; i < 2; i++) {
    const answered = page.waitForResponse((r) => r.request().method() === "POST");
    await unlockGate(page, "8264");
    await answered;
    await expect(page.locator("#grown-up-pin-input")).toHaveValue("");
    await expect(wrong).toBeInViewport();
  }
});
