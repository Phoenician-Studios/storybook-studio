import { retentionSchedule, waitlistRetentionSchedule } from "@storybook-studio/policy";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import Page from "./page";

// The published retention schedule (SS-115): every row of the one source the
// retention jobs read is on the public privacy notice.

describe("/privacy", () => {
  const html = renderToStaticMarkup(Page());

  it("renders every row of the retention schedule", () => {
    for (const row of retentionSchedule) {
      for (const text of [row.data, row.keptFor, row.deletion]) {
        expect(html).toContain(text.replace(/&/g, "&amp;"));
      }
    }
  });

  it("says what Google sign-in tells us and what we never tell Google, and that the waitlist is closed (SS-213)", () => {
    expect(html).toContain("your name, your email address and an ID for your Google account");
    expect(html).toContain("We never send Google anything about your child.");
    expect(html).toContain("closed to new sign-ups for now");
  });

  it("has a waitlist section with its own schedule: a grown-up's email only, double opt-in, how to leave (SS-45)", () => {
    expect(html).toContain('id="waitlist"');
    for (const row of waitlistRetentionSchedule) {
      for (const text of [row.data, row.keptFor, row.deletion]) expect(html).toContain(text.replace(/&/g, "&amp;"));
    }
    expect(html).toContain("nothing about your child");
    expect(html).toContain("works for 24 hours");
    expect(html).toContain("Every waitlist email has a link to leave the list.");
    expect(html).toContain("We don’t sell it or use it for advertising.");
  });

  it("says how backups age out, and never shows the internal enforcement notes", () => {
    expect(html).toContain("up to 30 days");
    for (const row of retentionSchedule) {
      if (row.notEnforcedByJob) expect(html).not.toContain(row.notEnforcedByJob);
    }
  });
});
