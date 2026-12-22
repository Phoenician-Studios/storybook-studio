import { describe, expect, it } from "vitest";
import {
  actions,
  consentPurposes,
  decide,
  disclosures,
  isSeparateConsentPurpose,
  separateConsentPurposes,
  separateConsentsFor,
  separateConsentToggles,
  type Action,
  type ConsentPurpose,
} from "../src";
import { aiJob, parentAWithPin, retarget, samples, scope, visitorA } from "./fixtures";

/** Who may take the action at all: the AI job runs Magic Polish requests (SS-83), a share link's holder reads the shared copy (SS-103), a parent does the rest. */
const actorFor = (action: Action) => (action === "magicPolish.run" ? aiJob : action === "book.viewShared" ? visitorA : parentAWithPin);

// The integral/separate-consent table (SS-62) and the gates it drives:
// one toggle per non-integral purpose, each refusing its features on the
// server while it is off. Synthetic data only.

const allPurposes: readonly ConsentPurpose[] = consentPurposes;

function withConsents<A extends Action>(action: A, purposes: readonly ConsentPurpose[]) {
  return retarget(samples[action] as never, { family: () => scope("fam-a", purposes) });
}

describe("the integral/separate-consent table", () => {
  it("has one toggle for every consent purpose except VPC, and none for VPC", () => {
    expect([...separateConsentPurposes].sort()).toEqual(allPurposes.filter((p) => p !== "vpc").sort());
    expect(new Set(separateConsentPurposes).size).toBe(separateConsentPurposes.length);
    expect(isSeparateConsentPurpose("vpc")).toBe(false);
    expect(isSeparateConsentPurpose("marketing")).toBe(false);
    for (const purpose of separateConsentPurposes) expect(isSeparateConsentPurpose(purpose)).toBe(true);
  });

  it("keeps print, shipping and payments integral (no toggle), and lists the never-allowed flows", () => {
    const byId = new Map(disclosures.map((row) => [row.id, row.class]));
    expect(byId.get("print_shipping")).toBe("integral");
    expect(byId.get("payments")).toBe("integral");
    expect(byId.get("ai_training")).toBe("prohibited");
    expect(byId.get("third_party_tracking")).toBe("prohibited");
    expect(byId.get("analytics")).toBe("separate");
    expect(new Set(disclosures.map((row) => row.id)).size).toBe(disclosures.length);
  });

  it("keeps safety moderation and legally required reports integral, with no toggle (SS-163, interim)", () => {
    const byId = new Map(disclosures.map((row) => [row.id, row]));
    expect(byId.get("safety_moderation")?.class).toBe("integral");
    expect(byId.get("legal_reports")?.class).toBe("integral");
    expect(byId.get("legal_reports")?.recipient).toMatch(/NCMEC/);
    expect(separateConsentToggles.map((row) => row.id)).not.toContain("safety_moderation");
    expect(separateConsentToggles.map((row) => row.id)).not.toContain("legal_reports");
  });

  it("prohibits advertising and the sale of child data", () => {
    const row = disclosures.find((r) => r.id === "advertising_or_sale");
    expect(row?.class).toBe("prohibited");
  });

  it("lists one toggle per separate row, in display order (SS-62; voice typing added in SS-72)", () => {
    expect(separateConsentToggles.map((row) => row.purpose)).toEqual(["ai_features", "narration", "voice_input", "co_authors", "share_links", "gallery", "analytics"]);
  });

  it("has no marketing row or purpose: marketing email is a parent-account opt-in, not child data", () => {
    expect((consentPurposes as readonly string[]).includes("marketing")).toBe(false);
    for (const row of disclosures) expect(row.id).not.toMatch(/marketing/);
  });

  it("gives every row a sentence for the direct notice", () => {
    for (const row of disclosures) expect(row.notice.trim().length, row.id).toBeGreaterThan(0);
    expect(new Set(disclosures.map((row) => row.notice)).size).toBe(disclosures.length);
  });

  it("gives every toggle a label and an explanation, and names only known actions", () => {
    for (const toggle of separateConsentToggles) {
      expect(toggle.title.length, toggle.id).toBeGreaterThan(0);
      expect(toggle.summary.length, toggle.id).toBeGreaterThan(0);
      for (const action of toggle.actions) expect(actions).toContain(action);
      // A toggle with no policy action must say where it is enforced.
      if (toggle.actions.length === 0) expect(toggle.otherGates.length, toggle.id).toBeGreaterThan(0);
    }
  });
});

describe("features are refused on the server while their toggle is off", () => {
  for (const toggle of separateConsentToggles) {
    for (const action of toggle.actions) {
      it(`${action} needs ${toggle.purpose}`, () => {
        const without = allPurposes.filter((p) => p !== toggle.purpose);
        expect(decide(actorFor(action), action, withConsents(action, without))).toEqual({ allowed: false, reason: "consent_required" });
        expect(decide(actorFor(action), action, withConsents(action, allPurposes))).toEqual({ allowed: true });
      });
    }
  }

  it("no action depends on a separate consent the table doesn't list for it", () => {
    for (const action of actions) {
      const listed = separateConsentsFor(action);
      const baseline = decide(parentAWithPin, action, withConsents(action, allPurposes));
      for (const purpose of separateConsentPurposes) {
        if (listed.includes(purpose)) continue;
        const without = allPurposes.filter((p) => p !== purpose);
        expect(decide(parentAWithPin, action, withConsents(action, without)), `${action} without ${purpose}`).toEqual(baseline);
      }
    }
  });

  it("lists the gated actions", () => {
    expect(separateConsentsFor("book.createShareLink")).toEqual(["share_links"]);
    expect(separateConsentsFor("book.viewShared")).toEqual(["share_links"]);
    // A parent can always see and turn off links (SS-103).
    expect(separateConsentsFor("book.listShareLinks")).toEqual([]);
    expect(separateConsentsFor("book.revokeShareLink")).toEqual([]);
    expect(separateConsentsFor("book.publishToGallery")).toEqual(["gallery"]);
    expect(separateConsentsFor("book.inviteCoAuthor")).toEqual(["co_authors"]);
    expect(separateConsentsFor("book.read")).toEqual([]);
  });
});
