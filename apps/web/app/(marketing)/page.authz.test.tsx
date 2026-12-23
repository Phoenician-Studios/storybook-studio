import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Route authorization test for the landing page (SS-45). The page is public
// and loads no family data and no waitlist data: all it asks the server is
// whether the waitlist is open here. Closed (switched off, as everywhere since
// SS-213, or not configured): no form, and the buttons go to /sign-in. Open:
// the form, with only the email field and the adult box. Synthetic data only.

const openWaitlist = vi.fn();
const recordLandingVisit = vi.fn();
vi.mock("@/lib/marketing/metrics", () => ({ recordLandingVisit: () => recordLandingVisit() }));
vi.mock("@/lib/waitlist/server", () => ({ openWaitlist: () => openWaitlist() }));
vi.mock("@/lib/waitlist/actions", () => ({ joinWaitlistAction: vi.fn() }));
vi.mock("next/script", () => ({ default: () => null }));

const { default: Page } = await import("./page");

beforeEach(() => {
  openWaitlist.mockReset();
  recordLandingVisit.mockReset();
  recordLandingVisit.mockResolvedValue(undefined);
});

const open = { siteKey: "synthetic-site-key", db: { synthetic: true }, config: { turnstileSecretKey: "synthetic-turnstile-secret", baseURL: "https://app.example.test" } };

describe("/ (the landing page)", () => {
  it("allowed: anyone sees the page; where the waitlist is open, the form asks for an email and the adult box only", async () => {
    openWaitlist.mockResolvedValue(open);
    const html = renderToStaticMarkup(await Page());
    expect(html).toContain("You’re the authors and illustrators. We’re the publisher.");
    expect(html).toContain('aria-label="Join the waitlist"');
    const inputs = [...html.matchAll(/<input[^>]*>/g)].map((m) => m[0]);
    expect(inputs).toHaveLength(2);
    expect(inputs[0]).toContain('type="email"');
    expect(inputs[1]).toContain('type="checkbox"');
    // Not pre-ticked.
    expect(inputs[1]).not.toContain("checked");
    expect(html).toContain("I’m 18 or older, and I’m a parent or legal guardian.");
    expect(html).toContain('href="/privacy"');
  });

  it("counts the visit on the server (SS-48), open or closed, and adds no analytics script, pixel or beacon to the page", async () => {
    for (const waitlist of [open, null]) {
      openWaitlist.mockResolvedValue(waitlist);
      const html = renderToStaticMarkup(await Page());
      // The copy mentions analytics and pixels (to say there are none); what matters is that no script or beacon is added.
      expect(html).not.toContain("<script");
      expect(html).not.toMatch(/sendBeacon|gtag|<img[^>]+width="1"/i);
    }
    expect(recordLandingVisit).toHaveBeenCalledTimes(2);
  });

  it("denied: where the waitlist is closed there is no form or mention of it, the buttons go to sign-in (SS-213), and the rest of the page still renders", async () => {
    openWaitlist.mockResolvedValue(null);
    const html = renderToStaticMarkup(await Page());
    expect(html).not.toContain("<form");
    expect(html).not.toContain("<input");
    expect(html).not.toMatch(/waitlist|aren’t open yet/i);
    expect(html.match(/<a href="\/sign-in"/g)).toHaveLength(2);
    expect(html).toContain("What we promise parents");
  });

  it("cross-family: nothing from the server's settings or any family reaches the page", async () => {
    openWaitlist.mockResolvedValue(open);
    const html = renderToStaticMarkup(await Page());
    expect(html).not.toContain("synthetic-turnstile-secret");
    expect(html).not.toContain("fam-");
    expect(html).not.toContain("example.test");
  });

  it("keeps both safety lines, shows no prices, and says the sample books aren't real children's work", async () => {
    openWaitlist.mockResolvedValue(null);
    const html = renderToStaticMarkup(await Page());
    expect(html).toContain("We never show ads to you or your child.");
    expect(html).toContain("We don’t sell your family’s information.");
    expect(html).not.toMatch(/[$€£]\s?\d/);
    expect(html).toContain("Not real children’s work.");
    // No third-party asset: every src and stylesheet is our own path.
    for (const [, url] of html.matchAll(/(?:src|href)="([^"]+)"/g)) expect(url).toMatch(/^[/#]/);
  });
});
