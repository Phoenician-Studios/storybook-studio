import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Route authorization test for /waitlist/confirm (SS-45). Public, no session:
// the token in the link is the only thing that lets the page act, and only on
// its own row. Allowed: a good link confirms and shows its own address.
// Denied: an expired, replaced, made-up or missing link confirms nothing and
// shows no address. Cross-family: the page passes on the token and nothing
// else, so no other parameter can name another row. Synthetic data only.

const confirmWaitlist = vi.fn();
const waitlistDatabase = vi.fn();
const openWaitlist = vi.fn();
const log = vi.fn();
const recordMarketing = vi.fn();
vi.mock("@/lib/marketing/metrics", () => ({ recordMarketing: (...args: unknown[]) => recordMarketing(...args) }));
vi.mock("@/lib/waitlist/server", () => ({ waitlistDatabase: () => waitlistDatabase(), openWaitlist: () => openWaitlist() }));
vi.mock("@/lib/log", () => ({ serverLog: { log: (...args: unknown[]) => log(...args) }, errorName: (e: unknown) => (e instanceof Error ? e.name : "unknown") }));
vi.mock("@storybook-studio/db/access", async (original) => ({
  ...(await original<typeof import("@storybook-studio/db/access")>()),
  confirmWaitlist: (...args: unknown[]) => confirmWaitlist(...args),
}));

const { default: Page, metadata } = await import("./page");

const db = { synthetic: true };
const render = async (params: Record<string, string | string[] | undefined>) => renderToStaticMarkup(await Page({ searchParams: Promise.resolve(params) }));

beforeEach(() => {
  for (const mock of [confirmWaitlist, waitlistDatabase, openWaitlist, log, recordMarketing]) mock.mockReset();
  waitlistDatabase.mockResolvedValue(db);
  openWaitlist.mockResolvedValue({ siteKey: "synthetic-site-key" });
});

describe("/waitlist/confirm", () => {
  it("counts an address joining the list once (SS-48): not a used link opened again, nor a bad link", async () => {
    confirmWaitlist.mockResolvedValueOnce({ status: "confirmed", email: "grown-up@example.test" });
    await render({ token: "synthetic-token" });
    expect(recordMarketing).toHaveBeenCalledWith({ name: "waitlist.confirmed" });
    confirmWaitlist.mockResolvedValueOnce({ status: "already_confirmed", email: "grown-up@example.test" });
    await render({ token: "synthetic-token" });
    for (const status of ["expired", "invalid"]) {
      confirmWaitlist.mockResolvedValueOnce({ status });
      await render({ token: "synthetic-token" });
    }
    expect(recordMarketing).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(recordMarketing.mock.calls)).not.toContain("example.test");
  });

  it("allowed: a good link confirms its own address and shows it", async () => {
    confirmWaitlist.mockResolvedValue({ status: "confirmed", email: "grown-up@example.test" });
    const html = await render({ token: "synthetic-token" });
    expect(confirmWaitlist).toHaveBeenCalledWith(db, "synthetic-token");
    expect(html).toContain("You’re on the waitlist");
    expect(html).toContain("grown-up@example.test");
    expect(html).toContain('href="/privacy#waitlist"');
  });

  it("allowed: the same link again says so and changes nothing", async () => {
    confirmWaitlist.mockResolvedValue({ status: "already_confirmed", email: "grown-up@example.test" });
    expect(await render({ token: "synthetic-token" })).toContain("You’re already on the waitlist");
  });

  it("denied: an expired or invalid link shows no address and offers the form again", async () => {
    confirmWaitlist.mockResolvedValue({ status: "expired" });
    const expired = await render({ token: "synthetic-token" });
    expect(expired).toContain("This link has expired");
    expect(expired).toContain("You’re not on the waitlist yet.");
    confirmWaitlist.mockResolvedValue({ status: "invalid" });
    const invalid = await render({ token: "made-up" });
    expect(invalid).toContain("This link doesn’t work");
    for (const html of [expired, invalid]) {
      expect(html).not.toContain("example.test");
      expect(html).toContain('href="/#waitlist"');
    }
  });

  it("denied: while the form is closed (SS-213), a dead link offers sign-in, not a form that isn't there", async () => {
    openWaitlist.mockResolvedValue(null);
    confirmWaitlist.mockResolvedValue({ status: "expired" });
    const html = await render({ token: "synthetic-token" });
    expect(html).toContain("it’s closed for now");
    expect(html).toContain('href="/sign-in"');
    expect(html).not.toContain('href="/#waitlist"');
  });

  it("denied: no token, or a repeated one, is passed on as no token", async () => {
    confirmWaitlist.mockResolvedValue({ status: "invalid" });
    await render({});
    expect(confirmWaitlist).toHaveBeenLastCalledWith(db, null);
    await render({ token: ["a", "b"] });
    expect(confirmWaitlist).toHaveBeenLastCalledWith(db, null);
  });

  it("cross-family: only the token is passed on; an email or an ID in the link is ignored", async () => {
    confirmWaitlist.mockResolvedValue({ status: "invalid" });
    const html = await render({ token: "synthetic-token", email: "someone-else@example.test", id: "another-row" });
    expect(confirmWaitlist).toHaveBeenCalledWith(db, "synthetic-token");
    expect(html).not.toContain("someone-else");
  });

  it("a database failure confirms nothing, says so, and logs neither the token nor an address", async () => {
    confirmWaitlist.mockRejectedValue(new Error("synthetic D1 error"));
    const html = await render({ token: "synthetic-token" });
    expect(html).toContain("Something went wrong");
    expect(JSON.stringify(log.mock.calls)).not.toContain("synthetic-token");
  });

  it("is not indexed and sends no referrer (the token is in the address)", () => {
    expect(metadata.robots).toEqual({ index: false, follow: false });
    expect(metadata.referrer).toBe("no-referrer");
  });
});
