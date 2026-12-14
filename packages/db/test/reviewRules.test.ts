import { describe, expect, it } from "vitest";
import {
  clearRefusal,
  escalateRefusal,
  flagProvenance,
  holdProvenance,
  jobReviewer,
  provenanceAfterBackstop,
  provenanceAfterBlock,
  type HoldState,
} from "../src/access/reviewRules";
import { retentionJobActorId } from "../src/access/retention/shared";

// The second-reviewer rule (SS-110), as pure functions. The data-access paths
// are checked against these, table-driven, in test/access/staffReview.authz.test.ts.

describe("reviewRules", () => {
  it("names the retention job the same way the jobs do", () => {
    expect(jobReviewer).toBe(retentionJobActorId);
  });

  it("a flag needs two reviewers for a child-safety category or an escalation; the escalator is the first", () => {
    expect(flagProvenance({ category: "profanity", escalatedBy: null })).toEqual({ twoReviewers: false, firstReviewer: null });
    expect(flagProvenance({ category: "fan_art", escalatedBy: "a" })).toEqual({ twoReviewers: true, firstReviewer: "a" });
    expect(flagProvenance({ category: "grooming", escalatedBy: null })).toEqual({ twoReviewers: true, firstReviewer: null });
  });

  it("clearing a two-reviewer item needs a first reviewer who is a person, and someone else", () => {
    const two = (firstReviewer: string | null) => ({ twoReviewers: true, firstReviewer });
    expect(clearRefusal({ twoReviewers: false, firstReviewer: null }, "a")).toBeNull();
    expect(clearRefusal(two(null), "a")).toBe("second_reviewer_required");
    expect(clearRefusal(two(jobReviewer), "a")).toBe("second_reviewer_required");
    expect(clearRefusal(two("a"), "a")).toBe("second_reviewer_required");
    expect(clearRefusal(two("a"), "b")).toBeNull();
  });

  it("only a two-reviewer hold the job set, not yet looked at, can be escalated", () => {
    expect(escalateRefusal({ hold: "needs_review", heldBy: jobReviewer, twoReviewers: false })).toBe("not_for_this_category");
    expect(escalateRefusal({ hold: "needs_review", heldBy: jobReviewer, twoReviewers: true })).toBeNull();
    expect(escalateRefusal({ hold: "blocked", heldBy: "a", twoReviewers: true })).toBe("already_escalated");
  });

  it("a block keeps the first blocker and the mark, takes over the job's hold, and a block adding the mark sets its own reviewer", () => {
    const plain = { twoReviewers: false, firstReviewer: null };
    const two = { twoReviewers: true, firstReviewer: null };
    const held = (hold: HoldState["hold"], heldBy: string | null, twoReviewers: boolean): HoldState => ({ hold, heldBy, twoReviewers });
    expect(provenanceAfterBlock(null, plain, "b")).toEqual({ heldBy: "b", twoReviewers: false });
    expect(provenanceAfterBlock(held("blocked", "a", false), plain, "b")).toEqual({ heldBy: "a", twoReviewers: false });
    expect(provenanceAfterBlock(held("blocked", "a", false), two, "b")).toEqual({ heldBy: "b", twoReviewers: true });
    expect(provenanceAfterBlock(held("blocked", "a", true), plain, "b")).toEqual({ heldBy: "a", twoReviewers: true });
    expect(provenanceAfterBlock(held("blocked", jobReviewer, true), plain, "b")).toEqual({ heldBy: "b", twoReviewers: true });
    expect(provenanceAfterBlock(held("needs_review", "a", true), plain, "b")).toEqual({ heldBy: "b", twoReviewers: true });
  });

  it("the backstop's hold is the job's, and an existing hold gaining the mark goes back to the job", () => {
    expect(provenanceAfterBackstop(null, false)).toEqual({ hold: "needs_review", heldBy: jobReviewer, twoReviewers: false });
    expect(provenanceAfterBackstop(null, true)).toEqual({ hold: "needs_review", heldBy: jobReviewer, twoReviewers: true });
    expect(provenanceAfterBackstop({ hold: "blocked", heldBy: "a", twoReviewers: false }, true)).toEqual({ hold: "blocked", heldBy: jobReviewer, twoReviewers: true });
    expect(provenanceAfterBackstop({ hold: "blocked", heldBy: "a", twoReviewers: true }, true)).toEqual({ hold: "blocked", heldBy: "a", twoReviewers: true });
    expect(provenanceAfterBackstop({ hold: "blocked", heldBy: "a", twoReviewers: false }, false)).toEqual({ hold: "blocked", heldBy: "a", twoReviewers: false });
  });

  it("a hold's provenance comes from its stored setter and mark", () => {
    expect(holdProvenance({ hold: "blocked", heldBy: "a", twoReviewers: true })).toEqual({ twoReviewers: true, firstReviewer: "a" });
  });
});
