import { describe, expect, it } from "vitest";
import { timeAgo } from "./versionView";

// The relative times the version history shows (SS-76), worked out on the server with no time zone.

describe("timeAgo", () => {
  const now = new Date(Date.UTC(2026, 11, 17, 12, 0, 0));
  const before = (minutes: number) => new Date(now.getTime() - minutes * 60_000);

  it("says how long ago in words a child can read", () => {
    expect(timeAgo(before(0), now)).toBe("just now");
    expect(timeAgo(before(-5), now)).toBe("just now");
    expect(timeAgo(before(1), now)).toBe("1 minute ago");
    expect(timeAgo(before(59), now)).toBe("59 minutes ago");
    expect(timeAgo(before(60), now)).toBe("1 hour ago");
    expect(timeAgo(before(23 * 60), now)).toBe("23 hours ago");
    expect(timeAgo(before(24 * 60), now)).toBe("yesterday");
    expect(timeAgo(before(12 * 24 * 60), now)).toBe("12 days ago");
  });
});
