import { expect, test } from "@playwright/test";
import { giveConsent, pageReady, signUpAndVerify, unlockGate } from "./helpers";

// E2E: the parent privacy dashboard (SS-66). The parent sees each child's
// data, can't delete without the grown-up PIN, deletes a child with it, and
// turns a separate consent off from the dashboard. Synthetic data only.

test("a parent reviews a child's data and deletes the profile behind the grown-up PIN", async ({ page }) => {
  await signUpAndVerify(page, `e2e-${crypto.randomUUID()}@example.test`);
  await giveConsent(page);

  await page.goto("/family/children");
  const add = page.getByRole("region", { name: "Add a child" });
  await add.getByLabel("First name or nickname").fill("Pip");
  await add.getByRole("radio", { name: /Junior/ }).check();
  await add.getByRole("radio", { name: "Fox" }).check();
  await add.getByLabel("PIN", { exact: true }).fill("2468");
  await add.getByLabel("Type it again").fill("2468");
  await add.getByRole("radio", { name: /^Off/ }).check();
  await add.getByRole("button", { name: "Add child" }).click();
  await page.waitForURL("**/family/children?added=1");

  await page.goto("/family");
  await page.getByRole("navigation", { name: "Parent" }).getByRole("link", { name: "Settings" }).click();
  await page.waitForURL("**/settings/privacy");
  const pip = page.getByRole("region", { name: "Pip", exact: true });
  await expect(pip.getByText("No books yet.")).toBeVisible();
  await expect(pip.getByText("No drawings or files yet.")).toBeVisible();
  await expect(pip.getByRole("heading", { name: "AI help log" })).toBeVisible();

  // Lock the gate: no delete form without the PIN.
  await page.goto("/settings/grown-up-pin");
  await page.getByRole("button", { name: "Lock now" }).click();
  await page.waitForURL("**/family?locked=1");
  await page.goto("/settings/privacy");
  await pageReady(page);
  await expect(page.getByRole("button", { name: "Delete Pip’s profile" })).toHaveCount(0);
  await unlockGate(page);
  await page.waitForURL("**/settings/privacy");

  // A separate consent turned on, then off, from the dashboard.
  const sharing = page.getByRole("region", { name: "Privacy and sharing" });
  // The switch moves before the server answers, and a refused save moves it back (SS-242).
  const narration = sharing.getByRole("button", { name: "Narration recording", exact: true });
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route("**/settings/privacy*", async (route) => {
    if (route.request().method() === "POST") await held;
    await route.continue();
  });
  await narration.click();
  await expect(narration).toHaveAttribute("aria-pressed", "true");
  await expect(sharing.getByText("Saving…")).toBeVisible();
  release();
  await expect(sharing.getByText("Saved.", { exact: true })).toBeVisible();
  await page.unroute("**/settings/privacy*");
  await page.reload();
  await expect(narration).toHaveAttribute("aria-pressed", "true");

  await page.route("**/settings/privacy*", (route) => (route.request().method() === "POST" ? route.abort() : route.continue()));
  await narration.click();
  await expect(sharing.getByText(/couldn’t check whether that was saved/)).toBeVisible();
  await expect(narration).toHaveAttribute("aria-pressed", "true");
  await page.unroute("**/settings/privacy*");

  await narration.click();
  await expect(sharing.getByText("Saved.", { exact: true })).toBeVisible();
  await expect(narration).toHaveAttribute("aria-pressed", "false");

  // Download everything (SS-66): the words and lists only, as JSON.
  const download = page.waitForEvent("download");
  await page.getByRole("link", { name: "Download a smaller file without the drawings" }).click();
  expect((await download).suggestedFilename()).toMatch(/^storybook-studio-children-\d{4}-\d{2}-\d{2}\.json$/);

  // The ZIP with the drawings and recordings (SS-166): one download through a signed URL.
  const zip = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download everything (books, drawings, recordings)" }).click();
  const zipFile = await zip;
  expect(zipFile.suggestedFilename()).toMatch(/^storybook-studio-children-\d{4}-\d{2}-\d{2}\.zip$/);
  expect(await zipFile.failure()).toBeNull();

  await page.getByLabel("I want to delete Pip’s profile and everything they made").check();
  await page.getByRole("button", { name: "Delete Pip’s profile" }).click();
  await page.waitForURL("**/settings/privacy?deleted=1");
  await expect(page.getByText("we hold no information about a child")).toBeVisible();
  await expect(page.getByText(/backups are removed within 30 days/)).toBeVisible();
});
