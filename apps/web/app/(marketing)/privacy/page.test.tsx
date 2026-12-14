import { retentionSchedule } from "@storybook-studio/policy";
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

  it("says how backups age out, and never shows the internal enforcement notes", () => {
    expect(html).toContain("up to 30 days");
    for (const row of retentionSchedule) {
      if (row.notEnforcedByJob) expect(html).not.toContain(row.notEnforcedByJob);
    }
  });
});
