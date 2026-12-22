import { disclosures, retentionSchedule } from "@storybook-studio/policy";
import { describe, expect, it } from "vitest";
import { directNotice, onlineNoticePlaceholder, operatorContactPlaceholder } from "./notice";

// The direct notice's content and version (SS-163): the elements COPPA
// §312.4(c)(1) lists, generated from the disclosures table and the retention
// schedule. Interim content, pending attorney review. Synthetic data only.

const allItems = directNotice.sections.flatMap((section) => section.items);
const allText = [directNotice.intro, ...allItems].join("\n");

describe("the direct notice", () => {
  it("has a new version, so new consents record it and older ones are asked again", () => {
    expect(directNotice.version).toBe("direct-notice-2026-12-interim-19");
    expect(directNotice.version).not.toBe("direct-notice-2026-12-interim-18");
    expect(directNotice.version).not.toBe("direct-notice-2026-12-interim-12");
    expect(directNotice.version).not.toBe("direct-notice-2026-12-interim-10");
    expect(directNotice.version).not.toBe("direct-notice-2026-12-interim-9");
    expect(directNotice.version).not.toBe("direct-notice-2026-12-interim-8");
    expect(directNotice.version).not.toBe("direct-notice-2026-12-interim-7");
    expect(directNotice.version).not.toBe("direct-notice-2026-12-interim-6");
    expect(directNotice.version).not.toBe("direct-notice-2026-12-interim-5");
    expect(directNotice.version).not.toBe("direct-notice-2026-12-interim-3");
    expect(directNotice.version).not.toBe("direct-notice-2026-12-interim-1");
    expect(directNotice.version).not.toBe("direct-notice-2026-12-draft");
    expect(directNotice.version).toMatch(/^[a-z0-9][a-z0-9.-]{0,63}$/);
  });

  it("stays marked as draft until counsel signs it off", () => {
    expect(directNotice.draft).toBe(true);
  });

  it("says consent is required and nothing is collected from the child without it (§312.4(c)(1)(ii))", () => {
    expect(directNotice.intro).toMatch(/consent is required/);
    expect(directNotice.intro).toMatch(/won’t collect, use or share any information from your child/);
  });

  it("lists every integral and optional recipient from the disclosures table (§312.4(c)(1)(iv))", () => {
    for (const row of disclosures) {
      if (row.class === "prohibited") continue;
      expect(allItems, row.id).toContain(row.notice);
    }
    const integral = directNotice.sections.find((s) => s.heading === "Who receives it to provide the service");
    const optional = directNotice.sections.find((s) => s.heading === "Who receives it only if you choose");
    for (const row of disclosures.filter((r) => r.class === "integral")) expect(integral?.items).toContain(row.notice);
    for (const row of disclosures.filter((r) => r.class === "separate")) expect(optional?.items).toContain(row.notice);
  });

  it("names the public, and the safety and legal-report recipients", () => {
    expect(allText).toMatch(/The public: anyone who has a private share link/);
    expect(allText).toMatch(/The public: anyone visiting the public gallery/);
    expect(allText).toMatch(/safety providers/);
    expect(allText).toMatch(/NCMEC/);
    expect(allText).toMatch(/child protective services or law enforcement/);
  });

  it("states what we never do, from the prohibited rows", () => {
    const never = directNotice.sections.find((s) => s.heading === "What we never do");
    for (const row of disclosures.filter((r) => r.class === "prohibited")) expect(never?.items).toContain(row.notice);
    expect(never?.items.join(" ")).toMatch(/never sell/);
  });

  it("says the parent can consent to collection without consenting to disclosure, except what is integral", () => {
    expect(allText).toMatch(/consent to us collecting and using your child’s information without consenting to us sharing it/);
    expect(allText).toMatch(/except the sharing above that the service needs to work/);
  });

  it("includes the retention schedule inline", () => {
    const section = directNotice.sections.find((s) => s.table !== undefined);
    expect(section?.heading).toBe("How long we keep it");
    expect(section?.table).toEqual(retentionSchedule);
  });

  it("says how to give consent, and holds the online-notice link and operator contact as placeholders", () => {
    expect(allText).toMatch(/To give consent, verify that you’re a parent/);
    expect(allItems).toContain(onlineNoticePlaceholder);
    expect(allItems).toContain(operatorContactPlaceholder);
    expect(operatorContactPlaceholder).toMatch(/to be added once the company is formed/);
  });

  it("has unique section headings and no empty sections", () => {
    const headings = directNotice.sections.map((s) => s.heading);
    expect(new Set(headings).size).toBe(headings.length);
    for (const section of directNotice.sections) expect(section.items.length, section.heading).toBeGreaterThan(0);
  });

  it("says a withdrawal deletes the child's information after 30 days, with reminders and a way back (SS-66)", () => {
    const choices = directNotice.sections.find((s) => s.heading === "Your choices")?.items.join(" ") ?? "";
    expect(choices).toMatch(/delete all of it 30 days later/);
    expect(choices).toMatch(/day 1 and day 23/);
    expect(choices).toMatch(/giving permission again cancels the deletion/);
    expect(choices).toMatch(/backups for up to 30 days/);
    expect(retentionSchedule.map((row) => row.id)).toContain("withdrawn_consent");
  });
});
