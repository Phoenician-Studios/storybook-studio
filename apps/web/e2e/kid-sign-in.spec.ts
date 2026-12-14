import { expect, test, type Page } from "@playwright/test";
import { giveConsent, grownUpPin, signUpAndVerify } from "./helpers";

// E2E: child sign-in by picture password under the parent session (SS-64).
// A parent adds a child, turns kid mode on, and the child taps the 4
// pictures for their PIN. While kid mode is on, the parent area is closed on
// this device; "I'm a grown-up" asks for the grown-up PIN (SS-65). Synthetic
// data only.

const pin = "2468"; // Tree, Fish, Star, Apple

async function addChild(page: Page, nickname: string) {
  await page.goto("/family/children");
  const form = page.getByRole("region", { name: "Add a child" });
  await form.getByLabel("First name or nickname").fill(nickname);
  await form.getByRole("radio", { name: /Junior/ }).check();
  await form.getByRole("radio", { name: "Fox" }).check();
  await form.getByLabel("PIN", { exact: true }).fill(pin);
  await form.getByLabel("Type it again").fill(pin);
  await form.getByRole("radio", { name: /^Off/ }).check();
  await form.getByRole("button", { name: "Add child" }).click();
  await page.waitForURL("**/family/children?added=1");
}

async function tap(page: Page, pictures: readonly string[]) {
  for (const name of pictures) await page.getByRole("button", { name, exact: true }).click();
}

test("a child signs in with their pictures, and can't reach the parent area", async ({ page }) => {
  await signUpAndVerify(page, `e2e-${crypto.randomUUID()}@example.test`);
  await giveConsent(page);
  await addChild(page, "Pip");

  await page.goto("/family");
  await page.getByRole("button", { name: "Start kid mode" }).click();
  await page.waitForURL("**/kids");
  await expect(page.getByRole("heading", { name: "Who’s making a book today?" })).toBeVisible();

  // The parent area is locked on this device as soon as kid mode is on.
  for (const path of ["/family", "/family/children", "/settings/consent"]) {
    await page.goto(path);
    await page.waitForURL("**/kids");
  }

  // One child in the family: the picture pad is already open. Wrong pictures first.
  await expect(page.getByRole("heading", { name: "Hi Pip! Tap your 4 secret pictures" })).toBeVisible();
  await tap(page, ["Sun", "Sun", "Sun", "Sun"]);
  await page.getByRole("button", { name: "Open my books" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Try again!" })).toBeVisible();

  await tap(page, ["Tree", "Fish", "Star", "Apple"]);
  await page.getByRole("button", { name: "Open my books" }).click();
  await page.waitForURL("**/kids/home");
  await expect(page.getByRole("heading", { name: "Hi Pip!" })).toBeVisible();

  // A signed-in child can't reach parent settings either, nor the account API.
  await page.goto("/settings/consent");
  await page.waitForURL("**/kids/home");
  const session = await page.request.get("/api/auth/get-session");
  expect(session.status()).toBe(403);

  // All done: back to the picker, still locked.
  await page.getByRole("button", { name: "All done" }).click();
  await page.waitForURL("**/kids");
  await page.goto("/family");
  await page.waitForURL("**/kids");

  // The grown-up leaves kid mode with the grown-up PIN (SS-65). A child's PIN doesn't work.
  await page.getByRole("link", { name: "I’m a grown-up" }).click();
  await page.waitForURL("**/kids/grown-up");
  await page.getByLabel("Grown-up PIN", { exact: true }).fill(pin);
  await page.getByRole("button", { name: "Unlock" }).click();
  await page.waitForURL("**/kids/grown-up?error=wrong_pin");
  await expect(page.getByRole("alert").filter({ hasText: "That isn’t the grown-up PIN." })).toBeVisible();
  await page.getByLabel("Grown-up PIN", { exact: true }).fill(grownUpPin);
  await page.getByRole("button", { name: "Unlock" }).click();
  await page.waitForURL("**/family");
  await expect(page.getByRole("button", { name: "Start kid mode" })).toBeVisible();
  await page.goto("/kids");
  await expect(page.getByRole("heading", { name: "Hand this device to your child" })).toBeVisible();
});

test("kid sign-in needs a parent session on the device", async ({ page }) => {
  await page.goto("/kids");
  await expect(page.getByRole("heading", { name: "Ask a grown-up to sign in" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Open my books" })).toHaveCount(0);
});
