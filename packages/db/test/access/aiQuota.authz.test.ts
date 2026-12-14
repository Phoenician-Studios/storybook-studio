import type { Actor, SystemActor } from "@storybook-studio/policy";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  AccessDeniedError,
  aiQuotaLimits,
  aiQuotaWindowStart,
  consumeAiQuota,
  InvalidInputError,
  purgeExpiredAiQuota,
  type AccessContext,
  type Database,
} from "../../src/access";
import { aiQuotaWindow, auditLog, childProfile } from "../../src/schema";
import { localD1 } from "./d1";
import { actors, grant, ids, revoke, seed } from "./seed";

// Authorization and behaviour tests for the AI rate-limit windows (SS-34),
// against a local D1. Synthetic data only; the rows hold IDs and counts.

let db: Database;
let dispose: () => Promise<void>;
const as = (actor: Actor): AccessContext => ({ db, actor });
const retentionJob: SystemActor = { kind: "system", job: "retention" };
const backupJob: SystemActor = { kind: "system", job: "backup" };
const minute = 60_000;
let clock = Date.UTC(2026, 11, 14, 12, 0, 30);
const at = () => new Date(clock);

beforeAll(async () => {
  ({ db, dispose } = await localD1());
  await seed(db);
  await grant(db, ids.famA, ["ai_features"], ids.parentA);
  await grant(db, ids.famB, ["ai_features"], ids.parentB);
}, 60_000);

afterAll(async () => {
  await dispose();
});

beforeEach(async () => {
  await db.delete(aiQuotaWindow);
  clock += 10 * minute; // a fresh window for every test
});

async function unitsOf(scope: "family" | "child", subjectId: string): Promise<number | null> {
  const [row] = await db
    .select({ units: aiQuotaWindow.units })
    .from(aiQuotaWindow)
    .where(and(eq(aiQuotaWindow.scope, scope), eq(aiQuotaWindow.subjectId, subjectId), eq(aiQuotaWindow.windowStart, aiQuotaWindowStart(at()))));
  return row?.units ?? null;
}

describe("consumeAiQuota: who may use AI quota on a page", () => {
  it("allows the child on their own page, counting the child and the family", async () => {
    expect(await consumeAiQuota(as(actors.childA), { pageId: ids.childPage, units: 1 }, at())).toEqual({ allowed: true });
    expect(await unitsOf("family", ids.famA)).toBe(1);
    expect(await unitsOf("child", ids.childA)).toBe(1);
  });

  it("allows the family's parent, counting the family only", async () => {
    expect(await consumeAiQuota(as(actors.parentA), { pageId: ids.childPage, units: 2 }, at())).toEqual({ allowed: true });
    expect(await unitsOf("family", ids.famA)).toBe(2);
    expect(await unitsOf("child", ids.childA)).toBeNull();
  });

  it("allows an invited co-author on their own page, counting the owning family", async () => {
    expect(await consumeAiQuota(as(actors.coAuthorB), { pageId: ids.coAuthorPage, units: 1 }, at())).toEqual({ allowed: true });
    expect(await unitsOf("family", ids.famA)).toBe(1);
    expect(await unitsOf("family", ids.famB)).toBeNull();
  });

  it("denies a sibling who isn't a contributor, and audits it", async () => {
    await expect(consumeAiQuota(as(actors.siblingA), { pageId: ids.childPage, units: 1 }, at())).rejects.toMatchObject({ reason: "not_a_contributor" });
    expect(await unitsOf("family", ids.famA)).toBeNull();
  });

  it("denies another family's child and parent (cross-family)", async () => {
    await expect(consumeAiQuota(as(actors.childB), { pageId: ids.childPage, units: 1 }, at())).rejects.toMatchObject({ reason: "outside_family" });
    await expect(consumeAiQuota(as(actors.parentC), { pageId: ids.childPage, units: 1 }, at())).rejects.toMatchObject({ reason: "outside_family" });
    expect(await unitsOf("family", ids.famA)).toBeNull();
    const denials = await db.select().from(auditLog).where(eq(auditLog.action, "authz.denied"));
    expect(denials.some((d) => (d.metadata as { attemptedAction?: string }).attemptedAction === "aiQuota.consume")).toBe(true);
  });

  it("denies a missing page like someone else's", async () => {
    await expect(consumeAiQuota(as(actors.parentA), { pageId: "page-missing", units: 1 }, at())).rejects.toMatchObject({ reason: "not_found" });
  });

  it("denies a system job", async () => {
    await expect(consumeAiQuota(as(retentionJob), { pageId: ids.childPage, units: 1 }, at())).rejects.toBeInstanceOf(AccessDeniedError);
  });

  it("denies once the family turns AI helpers off, and allows again when they turn them back on", async () => {
    await revoke(db, ids.famA, "ai_features", ids.parentA);
    await expect(consumeAiQuota(as(actors.childA), { pageId: ids.childPage, units: 1 }, at())).rejects.toMatchObject({ reason: "consent_required" });
    await grant(db, ids.famA, ["ai_features"], ids.parentA);
    expect(await consumeAiQuota(as(actors.childA), { pageId: ids.childPage, units: 1 }, at())).toEqual({ allowed: true });
  });

  it.each([0, -1, 1.5, aiQuotaLimits.child + 1])("rejects %s units", async (units) => {
    await expect(consumeAiQuota(as(actors.childA), { pageId: ids.childPage, units }, at())).rejects.toBeInstanceOf(InvalidInputError);
  });
});

describe("consumeAiQuota: the limits", () => {
  it("stops a child at their limit, without counting the refused call", async () => {
    for (let i = 0; i < aiQuotaLimits.child; i++) {
      expect((await consumeAiQuota(as(actors.childA), { pageId: ids.childPage, units: 1 }, at())).allowed).toBe(true);
    }
    expect(await consumeAiQuota(as(actors.childA), { pageId: ids.childPage, units: 1 }, at())).toEqual({ allowed: false });
    expect(await unitsOf("child", ids.childA)).toBe(aiQuotaLimits.child);
    // The family's units for the refused call were given back.
    expect(await unitsOf("family", ids.famA)).toBe(aiQuotaLimits.child);
  });

  it("refuses a call that would go over, even when some quota is left", async () => {
    expect((await consumeAiQuota(as(actors.childA), { pageId: ids.childPage, units: 18 }, at())).allowed).toBe(true);
    expect(await consumeAiQuota(as(actors.childA), { pageId: ids.childPage, units: 5 }, at())).toEqual({ allowed: false });
    expect((await consumeAiQuota(as(actors.childA), { pageId: ids.childPage, units: 2 }, at())).allowed).toBe(true);
  });

  it("stops the whole family at the family limit, and gives the child's units back", async () => {
    for (let i = 0; i < aiQuotaLimits.family / 5; i++) {
      expect((await consumeAiQuota(as(actors.parentA), { pageId: ids.childPage, units: 5 }, at())).allowed).toBe(true);
    }
    expect(await consumeAiQuota(as(actors.childA), { pageId: ids.childPage, units: 1 }, at())).toEqual({ allowed: false });
    expect(await unitsOf("family", ids.famA)).toBe(aiQuotaLimits.family);
    expect(await unitsOf("child", ids.childA)).toBe(0);
  });

  it("starts again in the next window", async () => {
    for (let i = 0; i < aiQuotaLimits.child / 5; i++) await consumeAiQuota(as(actors.childA), { pageId: ids.childPage, units: 5 }, at());
    expect((await consumeAiQuota(as(actors.childA), { pageId: ids.childPage, units: 1 }, at())).allowed).toBe(false);
    clock += minute;
    expect((await consumeAiQuota(as(actors.childA), { pageId: ids.childPage, units: 1 }, at())).allowed).toBe(true);
  });

  it("keeps families apart: one family's use doesn't touch another's", async () => {
    for (let i = 0; i < aiQuotaLimits.family / 5; i++) await consumeAiQuota(as(actors.parentA), { pageId: ids.childPage, units: 5 }, at());
    expect(await unitsOf("family", ids.famB)).toBeNull();
  });

  it("deletes a child's windows with the child profile", async () => {
    await db.insert(childProfile).values({ id: "kid-gone", familyId: ids.famA, nickname: "Kid G", ageBand: "5-8", avatar: "avatar-fox", pinHash: "hash:synthetic" });
    await db.insert(aiQuotaWindow).values({ familyId: ids.famA, childProfileId: "kid-gone", scope: "child", subjectId: "kid-gone", windowStart: at(), units: 3 });
    await db.delete(childProfile).where(eq(childProfile.id, "kid-gone"));
    expect(await unitsOf("child", "kid-gone")).toBeNull();
  });
});

describe("purgeExpiredAiQuota: the nightly retention rule", () => {
  it("deletes every window that has ended, however recent, and keeps the current one", async () => {
    const yesterday = new Date(clock - 23 * 60 * minute);
    const lastMinute = new Date(aiQuotaWindowStart(at()).getTime() - minute);
    await db.insert(aiQuotaWindow).values([
      { familyId: ids.famA, scope: "family", subjectId: ids.famA, windowStart: yesterday, units: 1 },
      { familyId: ids.famA, childProfileId: ids.childA, scope: "child", subjectId: ids.childA, windowStart: lastMinute, units: 1 },
    ]);
    await consumeAiQuota(as(actors.childA), { pageId: ids.childPage, units: 1 }, at());
    expect(await purgeExpiredAiQuota(as(retentionJob), at())).toBe(2);
    const left = await db.select().from(aiQuotaWindow);
    expect(left).toHaveLength(2);
    for (const row of left) expect(row.windowStart).toEqual(aiQuotaWindowStart(at()));
  });

  it("is the retention job's only", async () => {
    await expect(purgeExpiredAiQuota(as(backupJob), at())).rejects.toMatchObject({ reason: "system_not_allowed" });
    await expect(purgeExpiredAiQuota(as(actors.parentA), at())).rejects.toMatchObject({ reason: "system_only" });
    await expect(purgeExpiredAiQuota(as(actors.childB), at())).rejects.toMatchObject({ reason: "system_only" });
  });
});
