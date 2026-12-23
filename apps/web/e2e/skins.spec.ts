import { expect, test, type Page } from "@playwright/test";
import { setGrownUpPin, signUpAndVerify } from "./helpers";

// E2E: the two skins (SS-185, docs/skins.md). Lengths are read in rem. Grown-up route groups get 8 px
// corners, 1 px borders and 44 px controls; child-facing groups keep the kid
// values. Signed out, so no data is involved.

async function skin(page: Page, group: string) {
  return skinOf(page, `[data-route-group="${group}"]`);
}

async function skinOf(page: Page, selector: string) {
  return page.locator(selector).evaluate((el) => {
    const style = getComputedStyle(el);
    const read = (name: string) => style.getPropertyValue(name).trim();
    return {
      radius: parseFloat(read("--radius-card")),
      border: read("--border-card"),
      control: parseFloat(read("--spacing-control")),
      strong: read("--font-weight-strong"),
      ground: style.backgroundColor,
    };
  });
}

const grownUp = { radius: 0.5, border: "1px", control: 2.75, strong: "600", ground: "rgb(255, 255, 255)" };

test("grown-up screens get the grown-up skin", async ({ page }) => {
  for (const [path, group] of [["/", "marketing"], ["/sign-in", "account"], ["/admin/sign-in", "staff"]] as const) {
    await page.goto(path);
    expect(await skin(page, group), path).toEqual(grownUp);
  }

  // A real control: 44 px tall, 8 px corners, a 1 px field border, and a visible focus outline.
  await page.goto("/sign-in");
  const email = page.getByLabel("Your email");
  const box = await email.boundingBox();
  expect(box?.height).toBeGreaterThanOrEqual(44);
  expect(box?.height).toBeLessThan(48);
  await email.focus();
  const field = await email.evaluate((el) => {
    const style = getComputedStyle(el);
    return { radius: style.borderTopLeftRadius, border: style.borderTopWidth, outline: style.outlineWidth, outlineColor: style.outlineColor };
  });
  expect(field).toEqual({ radius: "8px", border: "1px", outline: "3px", outlineColor: "rgb(30, 39, 64)" });
});

test("kid screens keep the kid skin", async ({ page }) => {
  await page.goto("/kids");
  expect(await skin(page, "kids")).toEqual({ radius: 1, border: "2px", control: 3, strong: "700", ground: "rgb(255, 244, 226)" });
});

// SS-187: the parent's own steps inside the kids group wear the grown-up skin
// (data-skin="grown-up" on the screen, not on the group's layout); the look
// changes to the kid one when the child is choosing their profile. A parent
// with no children is enough: no child data is involved. Synthetic data only.
test("parent-facing screens in the kids group get the grown-up skin, kid screens there don't", async ({ page }) => {
  const kidSkin = { radius: 1, border: "2px", control: 3, strong: "700", ground: "rgb(255, 244, 226)" };
  const scoped = '[data-route-group="kids"] [data-skin="grown-up"]';
  const fills = () =>
    page.locator(scoped).evaluate((el) => {
      const box = el.getBoundingClientRect();
      return { fontFamily: getComputedStyle(el).fontFamily, width: box.width === innerWidth, height: box.height >= innerHeight };
    });

  await signUpAndVerify(page, `e2e-${crypto.randomUUID()}@example.test`);
  await setGrownUpPin(page);

  // The parent pages (SS-220): the grown-up skin with a cream ground, rounder cards and the serif.
  await page.goto("/family");
  expect(await skin(page, "parent")).toEqual({ ...grownUp, radius: 1, ground: "rgb(255, 249, 240)" });
  expect(await page.getByRole("heading", { level: 1 }).evaluate((el) => getComputedStyle(el).fontFamily)).toMatch(/^"?Newsreader/);

  // The handoff: grown-up values on the screen, kid values still on the layout around it.
  await page.goto("/kids");
  await expect(page.getByRole("heading", { name: "Hand this device to your child" })).toBeVisible();
  expect(await skinOf(page, scoped)).toEqual(grownUp);
  expect(await skin(page, "kids")).toEqual(kidSkin);
  const handoff = await fills();
  expect(handoff.fontFamily).not.toMatch(/Fredoka|Atkinson/);
  expect(handoff).toMatchObject({ width: true, height: true });
  const start = page.getByRole("button", { name: "Start kid mode" });
  expect((await start.boundingBox())?.height).toBe(44);
  await start.focus();
  expect(await start.evaluate((el) => [getComputedStyle(el).outlineWidth, getComputedStyle(el).outlineColor, getComputedStyle(el).borderTopLeftRadius])).toEqual([
    "3px",
    "rgb(30, 39, 64)",
    "8px",
  ]);

  // Kid mode on: the picker is the child's, in the kid look.
  await start.click();
  await page.waitForURL("**/kids");
  await expect(page.getByRole("heading", { name: "Who’s making a book today?" })).toBeVisible();
  await expect(page.locator("[data-skin]")).toHaveCount(0);
  expect(await skin(page, "kids")).toEqual(kidSkin);
  const grownUpLink = await page.getByRole("link", { name: "I’m a grown-up" }).boundingBox();
  expect(grownUpLink?.height).toBeGreaterThanOrEqual(48);

  // The grown-up PIN in kid mode: grown-up look; Back stays a 48 px target for a child.
  await page.getByRole("link", { name: "I’m a grown-up" }).click();
  await page.waitForURL("**/kids/grown-up");
  expect(await skinOf(page, scoped)).toEqual(grownUp);
  expect(await fills()).toMatchObject({ width: true, height: true });
  const pin = page.getByLabel("Grown-up PIN", { exact: true });
  expect((await pin.boundingBox())?.height).toBe(44);
  expect(await pin.evaluate((el) => [getComputedStyle(el).borderTopWidth, getComputedStyle(el).borderTopColor, getComputedStyle(el).borderTopLeftRadius])).toEqual([
    "1px",
    "rgb(138, 131, 114)",
    "8px",
  ]);
  for (const control of [page.getByRole("button", { name: "Unlock" }), page.getByRole("button", { name: "Sign out" })]) {
    expect((await control.boundingBox())?.height).toBeGreaterThanOrEqual(44);
  }
  const back = await page.getByRole("link", { name: "Back" }).boundingBox();
  expect(back?.height).toBeGreaterThanOrEqual(48);
  expect(back?.width).toBeGreaterThanOrEqual(48);
});
