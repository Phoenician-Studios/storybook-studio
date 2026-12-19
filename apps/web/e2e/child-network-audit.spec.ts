import { expect, test, type Page, type Request, type Response } from "@playwright/test";
import { childRouteApprovedOrigins, contentSecurityPolicy } from "../lib/security/csp";
import { giveConsent, grownUpPin, password, signUpAndVerify, unlockGate } from "./helpers";

// E2E network audit of every child-facing screen (SS-119, docs/network-audit.md).
// A parent sets up a child and turns kid mode on; from then on every request
// the browser makes must go to the app's own origin (or to an approved
// integral vendor in `childRouteApprovedOrigins`, today none), every page
// must carry the strict Content Security Policy, the browser must report no
// CSP violation from the app itself, and a third-party script that someone
// tries to add is blocked. The CSP is a response header, so it also checks
// that moving between a sign-in page (Turnstile allowed) and the strict pages
// by client-side navigation loads a fresh document (CspBoundary). Synthetic
// data only.

const childPin = "2468"; // Tree, Fish, Star, Apple
const strictPolicy = contentSecurityPolicy({ turnstile: false, development: true });

interface Violation {
  readonly blockedURI: string;
  readonly directive: string;
}

declare global {
  interface Window {
    __reportCspViolation?: (violation: Violation) => Promise<void>;
  }
}

/**
 * Every CSP violation on every document, kept in the test process so a later
 * navigation can't drop one (blocked inline scripts make no request).
 */
async function collectViolations(page: Page, audit: Audit): Promise<(Violation & { screen: string })[]> {
  const violations: (Violation & { screen: string })[] = [];
  await page.exposeBinding("__reportCspViolation", (_source, violation: Violation) => {
    if (audit.recording) violations.push({ ...violation, screen: audit.screen });
  });
  await page.addInitScript(() => {
    document.addEventListener("securitypolicyviolation", (event) => {
      void window.__reportCspViolation?.({ blockedURI: event.blockedURI, directive: event.effectiveDirective });
    });
  });
  return violations;
}

/** Turnstile's test site key passes on its own once its script has loaded. */
async function expectTurnstileToken(page: Page) {
  await expect(page.locator('input[name="cf-turnstile-response"]')).toHaveValue(/.+/, { timeout: 60_000 });
}

interface Audit {
  readonly requests: { url: string; screen: string; failure?: string }[];
  readonly documents: { url: string; csp: string | null }[];
  screen: string;
  recording: boolean;
}

function startAudit(page: Page): Audit {
  const audit: Audit = { requests: [], documents: [], screen: "", recording: false };
  page.on("request", (request: Request) => {
    if (audit.recording) audit.requests.push({ url: request.url(), screen: audit.screen });
  });
  page.on("requestfailed", (request: Request) => {
    const entry = audit.requests.findLast((recorded) => recorded.url === request.url());
    if (entry) entry.failure = request.failure()?.errorText ?? "failed";
  });
  page.on("response", (response: Response) => {
    if (!audit.recording || response.request().resourceType() !== "document") return;
    if (response.status() >= 300 && response.status() < 400) return;
    audit.documents.push({ url: response.url(), csp: response.headers()["content-security-policy"] ?? null });
  });
  return audit;
}

/** Third-party: any http(s) or ws(s) request whose origin isn't the app's own or an approved vendor. */
function thirdParty(audit: Audit, appOrigin: string) {
  return audit.requests.filter(({ url }) => {
    const parsed = new URL(url);
    if (parsed.protocol === "data:" || parsed.protocol === "blob:") return false;
    const origin = parsed.origin.replace(/^ws/, "http");
    return origin !== appOrigin && !childRouteApprovedOrigins.includes(origin);
  });
}

async function addChild(page: Page, nickname: string) {
  await page.goto("/family/children");
  const form = page.getByRole("region", { name: "Add a child" });
  await form.getByLabel("First name or nickname").fill(nickname);
  await form.getByRole("radio", { name: /Junior/ }).check();
  await form.getByRole("radio", { name: "Fox" }).check();
  await form.getByLabel("PIN", { exact: true }).fill(childPin);
  await form.getByLabel("Type it again").fill(childPin);
  await form.getByRole("radio", { name: /^Off/ }).check();
  await form.getByRole("button", { name: "Add child" }).click();
  await page.waitForURL("**/family/children?added=1");
}

/**
 * Wait until the page has loaded and made no new request for a moment.
 * (Playwright's "networkidle" doesn't apply to client-side navigations.)
 */
async function settle(page: Page, audit: Audit) {
  await page.waitForLoadState("load");
  let seen = -1;
  for (let i = 0; i < 30 && seen !== audit.requests.length; i++) {
    seen = audit.requests.length;
    await page.waitForTimeout(750);
  }
}

/** Every child screen this audit loads as a full page. */
const visited: string[] = [];

async function visit(page: Page, audit: Audit, path: string) {
  audit.screen = path;
  visited.push(path);
  await page.goto(path);
  await settle(page, audit);
}

test("child screens make first-party requests only, under a strict CSP", async ({ page, baseURL }) => {
  const appOrigin = new URL(baseURL ?? "http://localhost:3000").origin;
  const audit = startAudit(page);
  const violations = await collectViolations(page, audit);

  // Parent set-up (the sign-up page loads Turnstile: not a child screen, not audited).
  const email = `e2e-${crypto.randomUUID()}@example.test`;
  await signUpAndVerify(page, email);
  await giveConsent(page);
  await addChild(page, "Pip");
  await page.goto("/family");

  // Sign out and in again by client-side navigation: /family -> /sign-in needs
  // a fresh document for Turnstile, and /sign-in -> /family a fresh, strict one.
  await page.getByRole("button", { name: "Sign out" }).click();
  await page.waitForURL("**/sign-in");
  await expectTurnstileToken(page);
  await page.getByLabel("Your email").fill(email);
  await page.getByLabel("Password").fill(password);
  const familyDocument = page.waitForResponse(
    (response) => response.request().resourceType() === "document" && new URL(response.url()).pathname === "/family",
  );
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL("**/family");
  expect((await familyDocument).headers()["content-security-policy"]).toBe(strictPolicy);
  await settle(page, audit);

  // Kid mode from here on: everything the browser fetches is audited.
  audit.recording = true;
  audit.screen = "/kids (start kid mode)";
  await page.getByRole("button", { name: "Start kid mode" }).click();
  await page.waitForURL("**/kids");
  await settle(page, audit);
  for (const name of ["Tree", "Fish", "Star", "Apple"]) await page.getByRole("button", { name, exact: true }).click();
  audit.screen = "/kids/home";
  await page.getByRole("button", { name: "Open my books" }).click();
  await page.waitForURL("**/kids/home");
  await settle(page, audit);

  // The story planner: a new book, the Junior five cards, then the pages.
  audit.screen = "/books/[bookId]/plan";
  await page.getByRole("button", { name: "Start a story" }).click();
  await page.waitForURL("**/books/*/plan");
  const bookId = new URL(page.url()).pathname.split("/")[2] ?? "";
  for (const choice of ["A little dragon", "A cave on a hill", "Gets lost", "Asks a friend for help", "A big party"]) {
    await page.getByRole("button", { name: choice }).click();
    await page.getByRole("button", { name: /^(Next: |See my story plan)/ }).click();
  }
  await page.getByRole("button", { name: /: 12 pages$/ }).click();
  await page.getByRole("button", { name: "Make my pages" }).click();
  await expect(page.getByRole("heading", { name: "Your 12 pages are ready" })).toBeVisible();
  await settle(page, audit);

  // The page editor: words (on-device spellcheck worker) and a drawing (saved
  // through a signed /media upload URL), then the character library panel.
  await visit(page, audit, `/books/${bookId}/pages/1`);
  await page.getByRole("textbox", { name: "Words for this page" }).click();
  await page.keyboard.type("The dragon flys home.");
  const canvas = page.getByTestId("drawing-canvas");
  await canvas.scrollIntoViewIfNeeded();
  const box = await canvas.boundingBox();
  if (!box) throw new Error("drawing canvas not visible");
  const drawingUpload = page.waitForRequest((request) => new URL(request.url()).pathname.startsWith("/media/"));
  await page.mouse.move(box.x + box.width * 0.3, box.y + box.height * 0.3);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.5, { steps: 8 });
  await page.mouse.up();
  await expect(canvas).toHaveAttribute("aria-label", /\b1 mark so far/);
  // The drawing autosave uploads to a signed, first-party /media URL.
  await drawingUpload;
  await settle(page, audit);
  await visit(page, audit, `/books/${bookId}/pages/1?history=1`);
  await visit(page, audit, `/books/${bookId}/pages/2`);

  await visit(page, audit, `/books/${bookId}/plan`);
  await visit(page, audit, `/books/${bookId}/cover`);
  await visit(page, audit, `/books/${bookId}/flipbook`);
  await visit(page, audit, `/books/${bookId}/flipbook?preflight=1`);
  // The web flipbook viewer (SS-102) before approval: it shows no pages yet.
  await visit(page, audit, `/books/${bookId}/read`);
  await expect(page.getByText("This book isn’t finished yet.")).toBeVisible();
  await visit(page, audit, "/editor");
  await visit(page, audit, "/planner");
  await visit(page, audit, "/kids/home");
  await visit(page, audit, "/kids/grown-up");

  // The viewer shows approved books only, so a grown-up approves this one:
  // the child sends it, the parent leaves kid mode with the grown-up PIN and
  // approves it on the print checks (parent screens: not part of the audit),
  // then kid mode starts again.
  audit.screen = "/books/[bookId]/flipbook (send for approval)";
  await page.goto(`/books/${bookId}/flipbook`);
  await page.getByRole("button", { name: "Send for approval" }).click();
  await page.waitForURL(new RegExp(`/books/${bookId}/flipbook\\?sent=1$`));
  await settle(page, audit);
  audit.recording = false;
  await page.goto("/kids/home");
  await page.getByRole("button", { name: "All done" }).click();
  await page.waitForURL("**/kids");
  await page.getByRole("link", { name: "I’m a grown-up" }).click();
  await page.waitForURL("**/kids/grown-up");
  await page.getByLabel("Grown-up PIN", { exact: true }).fill(grownUpPin);
  await page.getByRole("button", { name: "Unlock" }).click();
  await page.waitForURL("**/family");
  await page.goto(`/books/${bookId}/preview`);
  if ((await page.getByRole("heading", { name: "Enter your grown-up PIN" }).count()) > 0) {
    await unlockGate(page);
    await page.waitForURL(`**/books/${bookId}/preview`);
  }
  const approval = page.getByRole("region", { name: "Grown-up approval" });
  await approval.getByRole("checkbox").check();
  await approval.getByRole("button", { name: "Approve for print" }).click();
  await expect(approval.getByText("Approved for print.")).toBeVisible();
  await page.goto("/family");
  await expect(page.getByRole("link", { name: "Read it" })).toBeVisible();
  await settle(page, audit);

  // Kid mode again: the approved book in the viewer, page by page, on a wide
  // screen (two pages) and a phone-sized one (one page at a time).
  audit.recording = true;
  audit.screen = "/kids (start kid mode again)";
  await page.getByRole("button", { name: "Start kid mode" }).click();
  await page.waitForURL("**/kids");
  for (const name of ["Tree", "Fish", "Star", "Apple"]) await page.getByRole("button", { name, exact: true }).click();
  await page.getByRole("button", { name: "Open my books" }).click();
  await page.waitForURL("**/kids/home");
  await settle(page, audit);
  await visit(page, audit, `/books/${bookId}/flipbook`);
  audit.screen = "/books/[bookId]/read (from the flipbook's link)";
  await page.getByRole("link", { name: "Read the book" }).click();
  await page.waitForURL(`**/books/${bookId}/read`);
  await settle(page, audit);
  await visit(page, audit, `/books/${bookId}/read`);
  const flipbook = page.getByRole("region", { name: /^Flipbook\. / });
  await expect(flipbook).toBeVisible();
  await expect(page.getByText("The dragon flys home.")).toBeVisible();
  await page.getByRole("button", { name: "Next pages" }).click();
  await expect(page.getByRole("status")).toHaveText(/^Pages 2–3 of \d+$/);
  // Without a pointer: the arrow keys turn the pages.
  await flipbook.focus();
  await page.keyboard.press("ArrowRight");
  await expect(page.getByRole("status")).toHaveText(/^Pages 4–5 of \d+$/);
  await page.keyboard.press("Home");
  await expect(page.getByRole("status")).toHaveText(/^Page 1 of \d+$/);
  // Read-aloud is switched off (no signed speech vendor), so it isn't offered.
  await expect(page.getByRole("button", { name: /^Hear/ })).toHaveCount(0);
  await settle(page, audit);
  const desktop = page.viewportSize();
  await page.setViewportSize({ width: 390, height: 780 });
  await visit(page, audit, `/books/${bookId}/read`);
  await page.getByRole("button", { name: "Next page", exact: true }).click();
  await expect(page.getByRole("status")).toHaveText(/^Page 2 of \d+$/);
  // Nothing wider than the phone's screen.
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await settle(page, audit);
  if (desktop) await page.setViewportSize(desktop);

  // 1. Only first-party requests.
  expect(audit.requests.length).toBeGreaterThan(20);
  expect(thirdParty(audit, appOrigin)).toEqual([]);

  // 2. Every page loaded in kid mode carries the strict policy (no third-party origin, no Turnstile).
  const loaded = audit.documents.map(({ url }) => new URL(url).pathname + new URL(url).search);
  expect(loaded).toEqual(expect.arrayContaining(visited));
  for (const document of audit.documents) expect(document, document.url).toEqual({ url: document.url, csp: strictPolicy });

  // 3. The app itself trips no CSP violation on any screen (the policy doesn't break a child screen).
  expect(violations).toEqual([]);

  // 4. A third-party script added to a child screen is blocked before any request.
  audit.screen = "injected third-party script";
  const blocked = await page.evaluate(
    () =>
      new Promise<string>((resolve) => {
        const script = document.createElement("script");
        script.src = "https://tracker.example.net/pixel.js";
        script.onload = () => resolve("loaded");
        script.onerror = () => resolve("blocked");
        document.head.append(script);
      }),
  );
  expect(blocked).toBe("blocked");
  await expect
    .poll(() => violations)
    .toEqual([
      { blockedURI: "https://tracker.example.net/pixel.js", directive: "script-src-elem", screen: "injected third-party script" },
    ]);
  // Chromium reports the attempt as a request that the CSP stopped before it left the browser.
  expect(thirdParty(audit, appOrigin)).toEqual([
    { url: "https://tracker.example.net/pixel.js", screen: "injected third-party script", failure: "csp" },
  ]);
});

test("the sign-in pages allow Turnstile, and nothing else from another origin", async ({ page }) => {
  for (const path of ["/sign-in", "/sign-up", "/admin/sign-in"]) {
    const response = await page.goto(path);
    expect(response?.headers()["content-security-policy"], path).toBe(
      contentSecurityPolicy({ turnstile: true, development: true }),
    );
  }
  // A child route next to them gets the strict policy.
  const kids = await page.goto("/kids");
  expect(kids?.headers()["content-security-policy"]).toBe(strictPolicy);
});

test("Grown-up sign-in from the kid screen loads the sign-in page with Turnstile working", async ({ page }) => {
  // /kids (strict) links to /sign-in with a client-side Link; the sign-in
  // page must arrive in its own document so Turnstile's script may load.
  await page.goto("/kids");
  const signInDocument = page.waitForResponse(
    (response) => response.request().resourceType() === "document" && new URL(response.url()).pathname === "/sign-in",
  );
  await page.getByRole("link", { name: "Grown-up sign-in" }).click();
  await page.waitForURL("**/sign-in");
  expect((await signInDocument).headers()["content-security-policy"]).toBe(
    contentSecurityPolicy({ turnstile: true, development: true }),
  );
  await expectTurnstileToken(page);
});
