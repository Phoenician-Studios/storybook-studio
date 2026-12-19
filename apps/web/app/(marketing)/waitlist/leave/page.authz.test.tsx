import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Route authorization test for /waitlist/leave (SS-45). Public, no session:
// the link's token is what lets someone leave, and opening the page deletes
// nothing (it asks first). Allowed: a good link gets the question, with the
// token in the form. Denied: a made-up, used or missing link gets "no longer
// works". Cross-family: the page never shows an address and passes on only
// the token. Synthetic data only.

const checkWaitlistLeaveLink = vi.fn();
const leaveWaitlist = vi.fn();
const waitlistDatabase = vi.fn();
const log = vi.fn();
vi.mock("@/lib/waitlist/server", () => ({ waitlistDatabase: () => waitlistDatabase() }));
vi.mock("@/lib/waitlist/actions", () => ({ leaveWaitlistAction: async () => undefined }));
vi.mock("@/lib/log", () => ({ serverLog: { log: (...args: unknown[]) => log(...args) }, errorName: (e: unknown) => (e instanceof Error ? e.name : "unknown") }));
vi.mock("@storybook-studio/db/access", async (original) => ({
  ...(await original<typeof import("@storybook-studio/db/access")>()),
  checkWaitlistLeaveLink: (...args: unknown[]) => checkWaitlistLeaveLink(...args),
  leaveWaitlist: (...args: unknown[]) => leaveWaitlist(...args),
}));

const { default: Page, metadata } = await import("./page");

const db = { synthetic: true };
const render = async (params: Record<string, string | string[] | undefined>) => renderToStaticMarkup(await Page({ searchParams: Promise.resolve(params) }));

beforeEach(() => {
  for (const mock of [checkWaitlistLeaveLink, leaveWaitlist, waitlistDatabase, log]) mock.mockReset();
  waitlistDatabase.mockResolvedValue(db);
});

describe("/waitlist/leave", () => {
  it("allowed: a good link is asked first; opening the page deletes nothing", async () => {
    checkWaitlistLeaveLink.mockResolvedValue(true);
    const html = await render({ token: "synthetic-leave-token" });
    expect(checkWaitlistLeaveLink).toHaveBeenCalledWith(db, "synthetic-leave-token");
    expect(leaveWaitlist).not.toHaveBeenCalled();
    expect(html).toContain("Leave the waitlist?");
    expect(html).toContain('name="token"');
    expect(html).toContain('value="synthetic-leave-token"');
    expect(html).toContain("backups are gone within 30 days");
  });

  it("denied: a made-up, used or missing link gets no form", async () => {
    checkWaitlistLeaveLink.mockResolvedValue(false);
    for (const params of [{ token: "made-up" }, {}, { token: ["a", "b"] }, { invalid: "1" }]) {
      const html = await render(params);
      expect(html).toContain("This link no longer works");
      expect(html).not.toContain("<form");
    }
  });

  it("cross-family: the page never shows an address, and an email or ID in the link is ignored", async () => {
    checkWaitlistLeaveLink.mockResolvedValue(true);
    const html = await render({ token: "synthetic-leave-token", email: "someone-else@example.test", id: "another-row" });
    expect(checkWaitlistLeaveLink).toHaveBeenCalledWith(db, "synthetic-leave-token");
    expect(html).not.toContain("example.test");
    expect(html).not.toContain("another-row");
  });

  it("after leaving: says so without touching the database", async () => {
    const html = await render({ done: "1" });
    expect(html).toContain("You’ve left the waitlist");
    expect(checkWaitlistLeaveLink).not.toHaveBeenCalled();
  });

  it("a database failure says so and logs no token", async () => {
    checkWaitlistLeaveLink.mockRejectedValue(new Error("synthetic D1 error"));
    expect(await render({ token: "synthetic-leave-token" })).toContain("Something went wrong");
    expect(JSON.stringify(log.mock.calls)).not.toContain("synthetic-leave-token");
    expect(await render({ failed: "1" })).toContain("Something went wrong");
  });

  it("is not indexed and sends no referrer (the token is in the address)", () => {
    expect(metadata.robots).toEqual({ index: false, follow: false });
    expect(metadata.referrer).toBe("no-referrer");
  });
});
