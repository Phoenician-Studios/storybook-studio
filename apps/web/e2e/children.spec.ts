import { expect, test } from "@playwright/test";
import { giveConsent, signUpAndVerify } from "./helpers";

// E2E: child profile creation (SS-63). Before consent the parent can't add a
// child; after consent they add one with only a nickname, an age group, a
// preset avatar, a PIN and an AI level (Off unless they pick another), and see its mode and AI level.
// Synthetic data only.

test("a parent adds a child profile only after giving consent", async ({ page }) => {
  await signUpAndVerify(page, `e2e-${crypto.randomUUID()}@example.test`);

  // Before consent: no form, only the way to consent.
  await page.goto("/family/children");
  await expect(page.getByRole("heading", { name: "Give consent first" })).toBeVisible();
  await expect(page.getByLabel("First name or nickname")).toHaveCount(0);

  await giveConsent(page);
  await page.getByRole("link", { name: "Add a child" }).click();
  await page.waitForURL("**/family/children?open=add#add");
  await expect(page.getByText("No children yet.")).toBeVisible();

  // The form asks only for the minimal fields, and the AI level starts at Off (SS-174); nothing else is pre-selected.
  const form = page.getByRole("region", { name: "Add a child" });
  await expect(form.getByRole("radio", { checked: true })).toHaveCount(1);
  await expect(form.getByRole("radio", { name: /^Off/ })).toBeChecked();
  // Each level says what it includes (SS-220), and that the family's own AI switch is still off.
  await expect(form.getByRole("radio", { name: /^Light/ })).toHaveAccessibleDescription(/Story Coach.*Word helper.*Hear my page.*Not included: Magic Polish/);
  await expect(form.getByRole("radio", { name: /^Full/ })).toHaveAccessibleDescription(/Magic Polish.*aren’t available yet/);
  await expect(form.getByRole("link", { name: "Go to Privacy and sharing" })).toBeVisible();
  await form.getByLabel("First name or nickname").fill("Pip");
  await form.getByRole("radio", { name: /Explorer/ }).check();
  await form.getByRole("radio", { name: "Owl" }).check();
  await form.getByLabel("PIN", { exact: true }).fill("2468");
  await form.getByLabel("Type it again").fill("1357");
  await form.getByRole("radio", { name: /^Light/ }).check();
  await form.getByRole("button", { name: "Add child" }).click();

  // Mismatched PINs are caught before the form is sent (SS-224; the server refuses them too), and nothing is added.
  await expect(form.getByText("The two PINs don’t match.")).toBeVisible();
  await expect(form.getByLabel("Type it again")).toBeFocused();
  await expect(form.getByLabel("First name or nickname")).toHaveValue("Pip");
  await expect(page.getByText("No children yet.")).toBeVisible();

  await form.getByLabel("First name or nickname").fill("Pip");
  await form.getByRole("radio", { name: /Explorer/ }).check();
  await form.getByRole("radio", { name: "Owl" }).check();
  await form.getByLabel("PIN", { exact: true }).fill("2468");
  await form.getByLabel("Type it again").fill("2468");
  await form.getByRole("radio", { name: /^Light/ }).check();
  await form.getByRole("button", { name: "Add child" }).click();

  await page.waitForURL("**/family/children?added=1");
  await expect(page.getByText("Profile added.")).toBeVisible();
  const list = page.getByRole("region", { name: "Meet your storytellers" });
  await expect(list.getByText("Pip")).toBeVisible();
  await expect(list.getByText(/Explorer · ages 9–12 · AI help: Light/)).toBeVisible();
  // Both sections are closed now; the heading opens the form again (SS-225).
  await expect(form.getByLabel("First name or nickname")).toBeHidden();
  await expect(page.getByRole("button", { name: "Save AI level for Pip" })).toBeHidden();
  await form.getByText("Add a child", { exact: true }).click();
  await expect(form.getByLabel("First name or nickname")).toBeVisible();
  // The PIN is never shown back.
  await expect(page.getByText("2468")).toHaveCount(0);
});

test("the children page is for signed-in parents only", async ({ page }) => {
  await page.goto("/family/children");
  await page.waitForURL("**/sign-in");
});
