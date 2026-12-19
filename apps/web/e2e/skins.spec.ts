import { expect, test, type Page } from "@playwright/test";

// E2E: the two skins (SS-185, docs/skins.md). Lengths are read in rem. Grown-up route groups get 8 px
// corners, 1 px borders and 44 px controls; child-facing groups keep the kid
// values. Signed out, so no data is involved.

async function skin(page: Page, group: string) {
  return page.locator(`[data-route-group="${group}"]`).evaluate((el) => {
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
