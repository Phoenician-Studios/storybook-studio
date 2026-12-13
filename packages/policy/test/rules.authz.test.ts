import { describe, expect, it } from "vitest";
import { can, decide, type Action } from "../src";
import { bookA, bookIn, childA, childPage, coAuthorB, familyA, parentA, parentAWithPin, scope } from "./fixtures";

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
