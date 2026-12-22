import { describe, expect, it } from "vitest";
import { actions, can, childDataActions, decide, type Action } from "../src";
import { aiJob, bookA, bookIn, childA, childPage, coAuthorB, familyA, parentA, parentAWithPin, printJob, retarget, samples, scope, visitorA } from "./fixtures";

describe("default deny", () => {
  it("denies an action the policy doesn't know", () => {
    expect(decide(parentAWithPin, "book.burn" as Action, familyA as never)).toEqual({
      allowed: false,
      reason: "unknown_action",
    });
  });
});

describe("consent", () => {
  const revoked = scope("fam-a", []);

  it("stops a child from doing anything once VPC is revoked", () => {
    const book = bookIn(revoked);
    expect(decide(childA, "book.read", book)).toEqual({ allowed: false, reason: "consent_required" });
    expect(decide(childA, "page.update", { ...childPage, book })).toEqual({ allowed: false, reason: "consent_required" });
    expect(decide(childA, "book.list", { type: "family", family: revoked })).toEqual({
      allowed: false,
      reason: "consent_required",
    });
  });

  it("ends every co-author's access when the family revokes co-author consent", () => {
    const book = bookIn(scope("fam-a", ["vpc", "share_links", "gallery"]));
    expect(can(coAuthorB, "book.read", book)).toBe(false);
    expect(can(coAuthorB, "page.read", { ...childPage, book })).toBe(false);
    expect(can(coAuthorB, "page.create", book)).toBe(false);
  });

  it("lets a parent keep working on their own books without optional consents", () => {
    const book = bookIn(scope("fam-a", ["vpc"]));
    expect(can(parentA, "book.read", book)).toBe(true);
    expect(can(parentA, "book.update", book)).toBe(true);
  });
});

describe("children can't buy, share publicly or message", () => {
  it.each([
    ["order.create", familyA],
    ["book.createShareLink", bookA],
    ["book.publishToGallery", bookA],
    ["book.approve", bookA],
    ["book.downloadPdf", bookA],
    ["book.inviteCoAuthor", bookA],
  ] as const)("%s", (action, resource) => {
    expect(decide(childA, action, resource as never)).toEqual({ allowed: false, reason: "child_not_allowed" });
  });

  it("message.send, to anyone", () => {
    for (const recipient of [
      { kind: "parent", familyId: "fam-a" },
      { kind: "child", familyId: "fam-a" },
      { kind: "parent", familyId: "fam-z" },
    ] as const) {
      expect(decide(childA, "message.send", { type: "message", family: familyA.family, recipient })).toEqual({
        allowed: false,
        reason: "child_not_allowed",
      });
    }
  });
});

describe("child data needs verifiable parental consent (SS-61)", () => {
  // Most child-data actions are the parent's own; print rendering (SS-97) is
  // the print job's, so it is checked as that job, under the same VPC gate.
  const actorFor = (action: Action) => (action === "printJob.render" ? printJob : action === "magicPolish.run" ? aiJob : action === "book.viewShared" ? visitorA : parentAWithPin);
  const withConsents = (purposes: Parameters<typeof scope>[1]) =>
    <R extends (typeof samples)[Action]>(resource: R): R => retarget(resource, { family: () => scope("fam-a", purposes) });

  it("denies the family's own parent every child-data write until VPC is on record", () => {
    for (const action of childDataActions) {
      const resource = withConsents(["share_links", "gallery", "co_authors", "narration"])(samples[action]);
      expect(decide(actorFor(action), action, resource as never), action).toEqual({ allowed: false, reason: "consent_required" });
    }
  });

  it("allows the same writes once VPC (and any separate consent the action needs) is granted", () => {
    for (const action of childDataActions) {
      const resource = withConsents(["vpc", "share_links", "gallery", "co_authors", "narration", "ai_features", "voice_input"])(samples[action]);
      expect(decide(actorFor(action), action, resource as never), action).toEqual({ allowed: true });
    }
  });

  it("leaves reading, listing and deleting open to the parent, so they can review and delete after revoking", () => {
    const revoked = withConsents([]);
    for (const action of ["book.read", "book.list", "book.delete", "childProfile.list", "childProfile.read", "childProfile.delete", "page.read", "asset.read", "asset.delete", "consent.read", "consent.record", "family.delete"] as const) {
      expect(decide(parentAWithPin, action, revoked(samples[action]) as never), action).toEqual({ allowed: true });
    }
  });

  it("never turns a denial into a different one: an outsider still gets outside_family", () => {
    const revoked = withConsents([]);
    for (const action of childDataActions) {
      const decision = decide({ kind: "parent", parentUserId: "parent-c", familyId: "fam-c", grownUpPinVerified: true }, action, revoked(samples[action]) as never);
      expect(decision.allowed, action).toBe(false);
    }
    expect(decide({ kind: "parent", parentUserId: "parent-c", familyId: "fam-c", grownUpPinVerified: true }, "book.create", revoked(familyA))).toEqual({
      allowed: false,
      reason: "outside_family",
    });
  });

  it("lists only known actions", () => {
    for (const action of childDataActions) expect(actions).toContain(action);
  });
});

// SS-64 acceptance criterion: a signed-in child can't reach parent settings,
// checkout or sharing, even with VPC and every separate consent granted.
describe("child session limits (SS-64)", () => {
  const everything = scope("fam-a", ["vpc", "ai_features", "narration", "gallery", "co_authors", "share_links", "analytics"]);
  const family = { ...familyA, family: everything };
  const book = bookIn(everything);
  const parentSettings: Action[] = [
    "family.read",
    "family.update",
    "family.delete",
    "consent.read",
    "consent.record",
    "consent.grantSeparate",
    "grownUpPin.set",
    "grownUpPin.unlock",
    "address.read",
    "address.manage",
    "auditLog.read",
    "childProfile.list",
    "childProfile.create",
  ];
  const checkout: Action[] = ["order.list", "order.create"];

  it("denies parent settings", () => {
    for (const action of parentSettings) {
      expect(decide(childA, action, family as never), action).toEqual({ allowed: false, reason: "child_not_allowed" });
    }
  });

  it("denies checkout and orders", () => {
    for (const action of checkout) {
      expect(decide(childA, action, family as never), action).toEqual({ allowed: false, reason: "child_not_allowed" });
    }
    expect(decide(childA, "order.read", { type: "order", family: everything, orderId: "order-a" })).toEqual({
      allowed: false,
      reason: "child_not_allowed",
    });
  });

  it("denies sharing, publishing, inviting and approving", () => {
    for (const action of ["book.createShareLink", "book.publishToGallery", "book.inviteCoAuthor", "book.approve"] as const) {
      expect(decide(childA, action, book), action).toEqual({ allowed: false, reason: "child_not_allowed" });
    }
  });

  it("denies signing in another child, or itself again", () => {
    for (const id of ["child-a", "sibling-a"]) {
      expect(decide(childA, "childProfile.signIn", { type: "childProfile", family: everything, childProfileId: id })).toEqual({
        allowed: false,
        reason: "child_not_allowed",
      });
    }
  });
});
