import type { Actor } from "@storybook-studio/policy";
import { consentPurposes as policyConsentPurposes } from "@storybook-studio/policy";
import { desc, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  AccessDeniedError,
  childModes,
  createBook,
  createChildProfile,
  defaultAiLevelByMode,
  defaultAiLevelFor,
  getBook,
  getChildProfile,
  InvalidInputError,
  listBooksSharedWithMe,
  listChildProfiles,
  listFamilyBooks,
  listMyChildBooks,
  listPages,
  updateBookTitle,
  updatePageLayout,
  updatePageText,
  type AccessContext,
  type Database,
} from "../../src/access";
import { asset, auditLog, book, childProfile, consentPurposes, cover, moderationFlag, page, storyPlan } from "../../src/schema";
import { verifyChildPin } from "../../src/access/childPin";
import { localD1 } from "./d1";
import { actors, grant, ids, revoke, seed } from "./seed";

// Authorization tests for every data-access function, against a local D1:
// allowed, denied and cross-family cases, and the audit row each denial
// writes. SS-28 gates merges on these.

let db: Database;
let dispose: () => Promise<void>;

beforeAll(async () => {
  ({ db, dispose } = await localD1());
  await seed(db);
});

afterAll(async () => {
  await dispose();
});

const as = (actor: Actor): AccessContext => ({ db, actor });
/** The actor with the grown-up PIN checked (SS-65): adding a child needs it. */
const withPin = (actor: Actor): Actor => (actor.kind === "parent" ? { ...actor, grownUpPinVerified: true } : actor);

async function lastAudit() {
  const [row] = await db.select().from(auditLog).orderBy(desc(auditLog.occurredAt), desc(auditLog.id)).limit(1);
  return row;
}

async function auditCount(): Promise<number> {
  return (await db.select({ id: auditLog.id }).from(auditLog)).length;
}

/** Expect a denial with this reason, and exactly one new audit row describing it. */
async function expectDenied(run: () => Promise<unknown>, reason: string, target: { type: string; id: string }, actorId: string) {
  const before = await auditCount();
  const error = await run().then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(AccessDeniedError);
  expect((error as AccessDeniedError).reason).toBe(reason);
  expect(await auditCount()).toBe(before + 1);
  const row = await lastAudit();
  expect(row).toMatchObject({
    action: "authz.denied",
    actorId,
    resourceType: target.type,
    resourceId: target.id,
  });
  expect(row?.metadata).toMatchObject({ reason });
}

describe("enums shared with the policy", () => {
  it("consent purposes match the schema", () => {
    expect([...policyConsentPurposes]).toEqual([...consentPurposes]);
  });
});

describe("child profiles", () => {
  it("parent lists their own family's children, without PIN hashes", async () => {
    const list = await listChildProfiles(as(actors.parentA), ids.famA);
    expect(list.map((c) => c.id).sort()).toEqual([ids.childA, ids.siblingA].sort());
    for (const c of list) expect(c).not.toHaveProperty("pinHash");
  });

  it("denies another family's parent, and logs it", async () => {
    await expectDenied(() => listChildProfiles(as(actors.parentC), ids.famA), "outside_family", { type: "family", id: ids.famA }, ids.parentC);
    const row = await lastAudit();
    expect(row).toMatchObject({ actorType: "parent", familyId: ids.famC });
    expect(row?.metadata).toMatchObject({ attemptedAction: "childProfile.list", resourceFamilyId: ids.famA });
  });

  it("denies a child listing profiles", async () => {
    await expectDenied(() => listChildProfiles(as(actors.childA), ids.famA), "child_not_allowed", { type: "family", id: ids.famA }, ids.childA);
    expect(await lastAudit()).toMatchObject({ actorType: "child", familyId: ids.famA });
  });

  it("lets a child read only their own profile", async () => {
    expect((await getChildProfile(as(actors.childA), ids.childA)).nickname).toBe("Kid A");
    await expectDenied(() => getChildProfile(as(actors.siblingA), ids.childA), "child_not_allowed", { type: "child_profile", id: ids.childA }, ids.siblingA);
  });

  it("denies a co-author and a child of another family", async () => {
    await expectDenied(() => getChildProfile(as(actors.coAuthorB), ids.childA), "outside_family", { type: "child_profile", id: ids.childA }, ids.parentB);
    await expectDenied(() => getChildProfile(as(actors.childB), ids.childA), "outside_family", { type: "child_profile", id: ids.childA }, ids.childB);
  });

  it("treats a missing profile like a denial", async () => {
    await expectDenied(() => getChildProfile(as(actors.parentA), "no-such-child"), "not_found", { type: "child_profile", id: "no-such-child" }, ids.parentA);
  });

  it("creates a profile only once the family has VPC", async () => {
    const created = await createChildProfile(as(withPin(actors.parentA)), ids.famA, {
      nickname: "Kid New",
      ageBand: "9-12",
      avatar: "avatar-bear",
      pin: "2468",
      aiLevel: "light",
    });
    expect(created).toEqual({ id: created.id, familyId: ids.famA, nickname: "Kid New", ageBand: "9-12", avatar: "avatar-bear", aiLevel: "light" });

    const input = { nickname: "Kid N", ageBand: "5-8", avatar: "avatar-fox", pin: "2468", aiLevel: "off" } as const;
    await expectDenied(() => createChildProfile(as(actors.parentN), ids.famNoConsent, input), "consent_required", { type: "family", id: ids.famNoConsent }, ids.parentN);
    expect(await db.select().from(childProfile).where(eq(childProfile.familyId, ids.famNoConsent))).toEqual([]);
  });

  it("denies creating a profile in another family or as a child", async () => {
    const input = { nickname: "Kid X", ageBand: "5-8", avatar: "avatar-fox", pin: "2468", aiLevel: "off" } as const;
    await expectDenied(() => createChildProfile(as(actors.parentC), ids.famA, input), "outside_family", { type: "family", id: ids.famA }, ids.parentC);
    await expectDenied(() => createChildProfile(as(actors.childA), ids.famA, input), "child_not_allowed", { type: "family", id: ids.famA }, ids.childA);
  });
});

describe("createChildProfile (SS-63)", () => {
  const valid = { nickname: "Kid Fresh", ageBand: "5-8", avatar: "avatar-owl", pin: "1357", aiLevel: "full" } as const;

  it("allowed: stores only nickname, age band, avatar, a salted PIN hash and the AI level, and never returns the hash", async () => {
    const created = await createChildProfile(as(withPin(actors.parentA)), ids.famA, valid);
    expect(Object.keys(created).sort()).toEqual(["ageBand", "aiLevel", "avatar", "familyId", "id", "nickname"]);
    const [row] = await db.select().from(childProfile).where(eq(childProfile.id, created.id));
    expect(row?.pinHash).toMatch(/^pbkdf2-sha256\$100000\$/);
    expect(row?.pinHash).not.toBe("1357");
    expect(await verifyChildPin("1357", row!.pinHash)).toBe(true);
    expect(await verifyChildPin("1358", row!.pinHash)).toBe(false);
    // The same PIN gets a different salt.
    const twin = await createChildProfile(as(withPin(actors.parentA)), ids.famA, { ...valid, nickname: "Kid Twin" });
    const [twinRow] = await db.select().from(childProfile).where(eq(childProfile.id, twin.id));
    expect(twinRow?.pinHash).not.toBe(row?.pinHash);
  });

  it("allowed: writes an audit row with IDs and the AI level only", async () => {
    const created = await createChildProfile(as(withPin(actors.parentA)), ids.famA, { ...valid, nickname: "Kid Audit" });
    const [row] = await db.select().from(auditLog).where(eq(auditLog.resourceId, created.id));
    expect(row).toMatchObject({ familyId: ids.famA, actorType: "parent", actorId: ids.parentA, action: "child_profile.created", resourceType: "child_profile" });
    expect(row?.metadata).toEqual({ aiLevel: "full" });
    expect(JSON.stringify(row)).not.toContain("Kid Audit");
  });

  it("allowed: the AI level and the mode can be read back by the family", async () => {
    const created = await createChildProfile(as(withPin(actors.parentA)), ids.famA, { ...valid, nickname: "Kid Level", aiLevel: "off", ageBand: "9-12" });
    const read = await getChildProfile(as(actors.parentA), created.id);
    expect(read).toMatchObject({ aiLevel: "off", ageBand: "9-12" });
    expect(childModes[read.ageBand]).toBe("explorer");
    expect(childModes["5-8"]).toBe("junior");
  });

  it("denied: refuses anything but the minimal fields, with no row written", async () => {
    const bad = [
      { ...valid, nickname: "" },
      { ...valid, nickname: "x".repeat(31) },
      { ...valid, nickname: "kid@example.test" },
      { ...valid, nickname: "555 0100" },
      { ...valid, nickname: "https://example.test" },
      { ...valid, avatar: "https://example.test/photo.jpg" },
      { ...valid, avatar: "avatar-unknown" },
      { ...valid, pin: "123" },
      { ...valid, pin: "12345" },
      { ...valid, pin: "abcd" },
      { ...valid, ageBand: "13-15" },
      { ...valid, aiLevel: "max" },
    ];
    const before = (await db.select({ id: childProfile.id }).from(childProfile)).length;
    for (const input of bad) {
      await expect(createChildProfile(as(withPin(actors.parentA)), ids.famA, input as unknown as typeof valid)).rejects.toBeInstanceOf(InvalidInputError);
    }
    expect((await db.select({ id: childProfile.id }).from(childProfile)).length).toBe(before);
  });

  it("the default AI level is Off for Junior and Explorer (SS-174, product plan §10 Q2)", () => {
    expect(defaultAiLevelByMode).toEqual({ junior: "off", explorer: "off" });
    expect(defaultAiLevelFor("5-8")).toBe("off");
    expect(defaultAiLevelFor("9-12")).toBe("off");
    // No mode's default may be above Off without a new product and legal decision.
    for (const level of Object.values(defaultAiLevelByMode)) expect(level).toBe("off");
  });

  it("allowed: with no AI level, a new child starts at Off in each age mode, on the server", async () => {
    for (const ageBand of ["5-8", "9-12"] as const) {
      const created = await createChildProfile(as(withPin(actors.parentA)), ids.famA, {
        nickname: `Kid Default ${ageBand === "5-8" ? "Junior" : "Explorer"}`,
        ageBand,
        avatar: valid.avatar,
        pin: valid.pin,
      });
      expect(created.aiLevel).toBe("off");
      const [row] = await db.select({ aiLevel: childProfile.aiLevel }).from(childProfile).where(eq(childProfile.id, created.id));
      expect(row?.aiLevel).toBe("off");
      const [audit] = await db.select().from(auditLog).where(eq(auditLog.resourceId, created.id));
      expect(audit?.metadata).toEqual({ aiLevel: "off" });
    }
  });

  it("ignores a default supplied by the client: only the server's per-mode default applies", async () => {
    const sneaky = {
      nickname: "Kid Sneaky",
      ageBand: "9-12",
      avatar: valid.avatar,
      pin: valid.pin,
      defaultAiLevel: "full",
      defaults: { junior: "full", explorer: "full" },
      defaultAiLevelByMode: { junior: "full", explorer: "full" },
    };
    const created = await createChildProfile(as(withPin(actors.parentA)), ids.famA, sneaky as unknown as Parameters<typeof createChildProfile>[2]);
    expect(created.aiLevel).toBe("off");
  });

  it("allowed: the parent's explicit pick at creation, Full included, with no plan or payment check", async () => {
    // Family A has no orders, subscription or plan of any kind: Full is included for everyone.
    for (const aiLevel of ["light", "full"] as const) {
      const created = await createChildProfile(as(withPin(actors.parentA)), ids.famA, { ...valid, nickname: `Kid Pick ${aiLevel}`, aiLevel });
      expect(created.aiLevel).toBe(aiLevel);
    }
  });

  it("denied: a level, Full included, without the grown-up PIN", async () => {
    const before = (await db.select({ id: childProfile.id }).from(childProfile)).length;
    await expect(createChildProfile(as(actors.parentA), ids.famA, { ...valid, nickname: "Kid NoPin" })).rejects.toMatchObject({ reason: "grown_up_pin_required" });
    await expect(createChildProfile(as(actors.parentA), ids.famA, { nickname: "Kid NoPin", ageBand: "5-8", avatar: valid.avatar, pin: valid.pin })).rejects.toMatchObject({
      reason: "grown_up_pin_required",
    });
    expect((await db.select({ id: childProfile.id }).from(childProfile)).length).toBe(before);
  });

  it("existing profiles keep their stored level: the new default never raises or lowers anyone", async () => {
    const existing = await db.select({ id: childProfile.id, aiLevel: childProfile.aiLevel }).from(childProfile);
    expect(existing.length).toBeGreaterThan(0);
    await createChildProfile(as(withPin(actors.parentA)), ids.famA, { nickname: "Kid Later", ageBand: "5-8", avatar: valid.avatar, pin: valid.pin });
    const after = await db.select({ id: childProfile.id, aiLevel: childProfile.aiLevel }).from(childProfile);
    for (const row of existing) expect(after.find((r) => r.id === row.id)?.aiLevel).toBe(row.aiLevel);
  });

  it("defaultAiLevelFor: reads the mode's default from the server's table (SS-82)", () => {
    const configured = { junior: "light", explorer: "off" } as const;
    expect(defaultAiLevelFor("5-8", configured)).toBe("light");
    expect(defaultAiLevelFor("9-12", configured)).toBe("off");
    expect(defaultAiLevelFor("5-8", { junior: null, explorer: null })).toBeNull();
  });

  it("allowed: accepts letters from any language, spaces, hyphens and apostrophes", async () => {
    for (const nickname of ["Zoë", "Ana-Lu", "D’Arcy", "Little Bean"]) {
      expect((await createChildProfile(as(withPin(actors.parentA)), ids.famA, { ...valid, nickname })).nickname).toBe(nickname);
    }
  });

  it("denied: a VPC withdrawal that lands after the policy check still stops the write", async () => {
    // Simulate the race: the policy saw VPC, then it was withdrawn before the batch ran.
    const ctx = as(withPin(actors.parentA));
    const racing: AccessContext = {
      actor: ctx.actor,
      db: new Proxy(db, {
        get(target, prop, receiver) {
          if (prop === "batch") {
            return async (queries: Parameters<Database["batch"]>[0]) => {
              await revoke(db, ids.famA, "vpc", ids.parentA);
              return target.batch(queries);
            };
          }
          const value: unknown = Reflect.get(target, prop, receiver);
          return typeof value === "function" ? value.bind(target) : value;
        },
      }),
    };
    const before = (await db.select({ id: childProfile.id }).from(childProfile)).length;
    const createdAudits = async () => (await db.select({ id: auditLog.id }).from(auditLog).where(eq(auditLog.action, "child_profile.created"))).length;
    const auditsBefore = await createdAudits();
    await expect(createChildProfile(racing, ids.famA, { ...valid, nickname: "Kid Race" })).rejects.toMatchObject({ reason: "consent_required" });
    expect((await db.select({ id: childProfile.id }).from(childProfile)).length).toBe(before);
    expect(await createdAudits()).toBe(auditsBefore);
    await grant(db, ids.famA, ["vpc"], ids.parentA);
  });

  it("cross-family: a parent can't list, read or create another family's children", async () => {
    const created = await createChildProfile(as(withPin(actors.parentA)), ids.famA, { ...valid, nickname: "Kid Private" });
    await expectDenied(() => getChildProfile(as(actors.parentC), created.id), "outside_family", { type: "child_profile", id: created.id }, ids.parentC);
    await expectDenied(() => listChildProfiles(as(actors.coAuthorB), ids.famA), "outside_family", { type: "family", id: ids.famA }, ids.parentB);
    await expectDenied(() => createChildProfile(as(actors.coAuthorB), ids.famA, valid), "outside_family", { type: "family", id: ids.famA }, ids.parentB);
    expect((await listChildProfiles(as(actors.coAuthorB), ids.famB)).map((c) => c.id)).not.toContain(created.id);
  });
});

describe("books", () => {
  it("family parent and child see the family bookshelf", async () => {
    for (const actor of [actors.parentA, actors.childA, actors.siblingA]) {
      const list = await listFamilyBooks(as(actor), ids.famA);
      expect(list.map((b) => b.id)).toEqual(expect.arrayContaining([ids.bookA, ids.bookA2]));
    }
  });

  it("denies another family's bookshelf", async () => {
    await expectDenied(() => listFamilyBooks(as(actors.childB), ids.famA), "outside_family", { type: "family", id: ids.famA }, ids.childB);
    await expectDenied(() => listFamilyBooks(as(actors.coAuthorB), ids.famA), "outside_family", { type: "family", id: ids.famA }, ids.parentB);
  });

  it("a child's own books are only the ones they work on (SS-217)", async () => {
    expect((await listMyChildBooks(as(actors.childA))).map((b) => b.id)).toEqual([ids.bookA]);
    // Same family, no role on any book: neither the sibling's book nor the parent's own.
    expect(await listMyChildBooks(as(actors.siblingA))).toEqual([]);
    // Cross-family, and never for a grown-up, who has listFamilyBooks.
    expect((await listMyChildBooks(as(actors.childB))).map((b) => b.familyId)).not.toContain(ids.famA);
    expect(await listMyChildBooks(as(actors.parentA))).toEqual([]);
  });

  it("the bookshelf says each book's hero and whether it has pages, and hides a grown-up's plan from a child (SS-229)", async () => {
    const shelf = async (actor: Actor) => (await listFamilyBooks(as(actor), ids.famA)).find((b) => b.id === ids.bookA);
    expect(await shelf(actors.parentA)).toMatchObject({ hero: null, hasPages: true });
    const empty = await createBook(as(actors.parentA), ids.famA, { title: "", mode: "parent" });
    expect((await listFamilyBooks(as(actors.parentA), ids.famA)).find((b) => b.id === empty.id)).toMatchObject({ hero: null, hasPages: false });
    await db.delete(book).where(eq(book.id, empty.id));

    const board = { character: { name: "Synthetic Hero", traits: "", wants: "" }, setting: { place: "", when: "" }, storyTypes: [], board: { beginning: [], middle: [], end: [] }, template: null };
    const [before] = await db.select({ mode: book.mode }).from(book).where(eq(book.id, ids.bookA));
    await db.insert(storyPlan).values({ bookId: ids.bookA, structure: "parent_board", answers: board });
    await db.update(book).set({ mode: "parent" }).where(eq(book.id, ids.bookA));
    expect((await shelf(actors.parentA))?.hero).toEqual({ kind: "typed", text: "Synthetic Hero" });
    expect((await shelf(actors.childA))?.hero).toBeNull();
    await db.update(book).set({ mode: before!.mode }).where(eq(book.id, ids.bookA));
    await db.delete(storyPlan).where(eq(storyPlan.bookId, ids.bookA));
  });

  it("a child's own books carry the hero of their plan, never a grown-up's hidden one (SS-218)", async () => {
    const heroes = async () => (await listMyChildBooks(as(actors.childA))).map((b) => b.hero);
    expect(await heroes()).toEqual([null]);
    const plan = async (structure: string, answers: Record<string, unknown>) => {
      await db.delete(storyPlan).where(eq(storyPlan.bookId, ids.bookA));
      await db.insert(storyPlan).values({ bookId: ids.bookA, structure, answers });
    };
    const hero = { kind: "choice", choiceId: "dragon" };
    await plan("junior_spine", { hero });
    expect(await heroes()).toEqual([hero]);
    await plan("junior_spine", { hero: { kind: "typed", text: "  " } });
    expect(await heroes()).toEqual([null]);

    const board = { character: { name: "Synthetic Hero", traits: "", wants: "" }, setting: { place: "", when: "" }, storyTypes: [], board: { beginning: [], middle: [], end: [] } };
    await plan("explorer_board", board);
    expect(await heroes()).toEqual([{ kind: "typed", text: "Synthetic Hero" }]);
    // The parent board is the grown-up's while the book is in parent mode, and opens to the child once it isn't.
    await plan("parent_board", { ...board, template: null });
    await db.update(book).set({ mode: "parent" }).where(eq(book.id, ids.bookA));
    expect(await heroes()).toEqual([null]);
    await db.update(book).set({ mode: "co" }).where(eq(book.id, ids.bookA));
    expect(await heroes()).toEqual([{ kind: "typed", text: "Synthetic Hero" }]);
    // A plan that can't be read never breaks the child's home.
    await plan("junior_spine", { hero: "not an answer" });
    expect(await heroes()).toEqual([null]);
    await db.delete(storyPlan).where(eq(storyPlan.bookId, ids.bookA));
  });

  it("a child's own books are named by their cover title, else the book's name (SS-218)", async () => {
    const titles = async () => (await listMyChildBooks(as(actors.childA))).map((b) => b.title);
    expect(await titles()).toEqual(["Synthetic Book A"]);
    await db.insert(cover).values({ bookId: ids.bookA, title: "Synthetic Cover" });
    expect(await titles()).toEqual(["Synthetic Cover"]);
    await db.update(cover).set({ title: "" }).where(eq(cover.bookId, ids.bookA));
    expect(await titles()).toEqual(["Synthetic Book A"]);
    await db.delete(cover).where(eq(cover.bookId, ids.bookA));
  });

  it("cross-family: a role on a book outside the session's family shows nothing (SS-217)", async () => {
    expect(await listMyChildBooks(as({ ...actors.childA, familyId: ids.famB }))).toEqual([]);
  });

  it("co-author reads only the book they were invited to", async () => {
    expect((await getBook(as(actors.coAuthorB), ids.bookA)).id).toBe(ids.bookA);
    await expectDenied(() => getBook(as(actors.coAuthorB), ids.bookA2), "outside_family", { type: "book", id: ids.bookA2 }, ids.parentB);
    expect((await listBooksSharedWithMe(as(actors.coAuthorB))).map((b) => b.id)).toEqual([ids.bookA]);
    expect(await listBooksSharedWithMe(as(actors.parentC))).toEqual([]);
  });

  it("denies other families and missing books", async () => {
    await expectDenied(() => getBook(as(actors.parentC), ids.bookA), "outside_family", { type: "book", id: ids.bookA }, ids.parentC);
    await expectDenied(() => getBook(as(actors.parentA), "no-such-book"), "not_found", { type: "book", id: "no-such-book" }, ids.parentA);
  });

  it("a child who creates a book can keep editing it; a sibling can't", async () => {
    const created = await createBook(as(actors.siblingA), ids.famA, { title: "Synthetic Sibling Book", mode: "kid" });
    const renamed = await updateBookTitle(as(actors.siblingA), created.id, "Renamed");
    expect(renamed.title).toBe("Renamed");
    await expectDenied(() => updateBookTitle(as(actors.childA), created.id, "Mine now"), "not_a_contributor", { type: "book", id: created.id }, ids.childA);
  });

  it("denies creating a book in another family", async () => {
    await expectDenied(() => createBook(as(actors.coAuthorB), ids.famA, { title: "X", mode: "parent" }), "outside_family", { type: "family", id: ids.famA }, ids.parentB);
  });

  it("co-authors can't change book settings, and a denial changes nothing", async () => {
    await expectDenied(() => updateBookTitle(as(actors.coAuthorB), ids.bookA, "Hijacked"), "co_author_not_allowed", { type: "book", id: ids.bookA }, ids.parentB);
    await expectDenied(() => updateBookTitle(as(actors.parentC), ids.bookA, "Hijacked"), "outside_family", { type: "book", id: ids.bookA }, ids.parentC);
    const [row] = await db.select({ title: book.title }).from(book).where(eq(book.id, ids.bookA));
    expect(row?.title).toBe("Synthetic Book A");
  });
});

describe("pages", () => {
  it("lists pages for the family and the invited co-author only", async () => {
    expect(await listPages(as(actors.childA), ids.bookA)).toHaveLength(2);
    expect(await listPages(as(actors.coAuthorB), ids.bookA)).toHaveLength(2);
    await expectDenied(() => listPages(as(actors.parentC), ids.bookA), "outside_family", { type: "book", id: ids.bookA }, ids.parentC);
    await expectDenied(() => listPages(as(actors.childB), ids.bookA), "outside_family", { type: "book", id: ids.bookA }, ids.childB);
  });

  it("child edits their page; co-author edits only their own", async () => {
    expect((await updatePageText(as(actors.childA), ids.childPage, "New synthetic text")).text).toBe("New synthetic text");
    expect((await updatePageText(as(actors.coAuthorB), ids.coAuthorPage, "Adult synthetic text")).text).toBe("Adult synthetic text");
    await expectDenied(() => updatePageText(as(actors.coAuthorB), ids.childPage, "Overwrite"), "co_author_not_allowed", { type: "page", id: ids.childPage }, ids.parentB);
    const [row] = await db.select({ text: page.text }).from(page).where(eq(page.id, ids.childPage));
    expect(row?.text).toBe("New synthetic text");
  });

  it("denies non-contributing siblings, other families and missing pages", async () => {
    await expectDenied(() => updatePageText(as(actors.siblingA), ids.childPage, "x"), "not_a_contributor", { type: "page", id: ids.childPage }, ids.siblingA);
    await expectDenied(() => updatePageText(as(actors.parentC), ids.childPage, "x"), "outside_family", { type: "page", id: ids.childPage }, ids.parentC);
    await expectDenied(() => updatePageText(as(actors.parentA), "no-such-page", "x"), "not_found", { type: "page", id: "no-such-page" }, ids.parentA);
  });

  it("changes a page's layout for whoever may change the page, keeping its words", async () => {
    const changed = await updatePageLayout(as(actors.childA), ids.childPage, "full_bleed");
    expect(changed).toMatchObject({ id: ids.childPage, layout: "full_bleed", text: "New synthetic text" });
    await expect(updatePageLayout(as(actors.childA), ids.childPage, "sideways")).rejects.toBeInstanceOf(InvalidInputError);
    await expectDenied(() => updatePageLayout(as(actors.coAuthorB), ids.childPage, "text_only"), "co_author_not_allowed", { type: "page", id: ids.childPage }, ids.parentB);
    await expectDenied(() => updatePageLayout(as(actors.siblingA), ids.childPage, "text_only"), "not_a_contributor", { type: "page", id: ids.childPage }, ids.siblingA);
    await expectDenied(() => updatePageLayout(as(actors.parentC), ids.childPage, "text_only"), "outside_family", { type: "page", id: ids.childPage }, ids.parentC);
    const [row] = await db.select({ layout: page.layout }).from(page).where(eq(page.id, ids.childPage));
    expect(row?.layout).toBe("full_bleed");
    await updatePageLayout(as(actors.parentA), ids.childPage, "picture_top");
  });
});

describe("staff", () => {
  const admin: Actor = { kind: "admin", staffId: "staff-1" };
  const bookFor = (id: string) => getBook(as(admin), id);

  it("can't read a book that isn't under review", async () => {
    await expectDenied(() => bookFor(ids.bookA2), "staff_not_allowed", { type: "book", id: ids.bookA2 }, "staff-1");
    // Filed under no family (SS-110): the family's parents may read their own rows and must not learn that staff tried.
    expect(await lastAudit()).toMatchObject({ actorType: "staff", familyId: null, metadata: { resourceFamilyId: ids.famA } });
  });

  it("can read a book while a flag on one of its pages is open, and not after", async () => {
    const [flag] = await db
      .insert(moderationFlag)
      .values({ familyId: ids.famA, pageId: ids.childPage, source: "text_filter", category: "personal_info" })
      .returning({ id: moderationFlag.id });
    expect((await bookFor(ids.bookA)).id).toBe(ids.bookA);
    expect(await listPages(as(admin), ids.bookA)).toHaveLength(2);

    await db.update(moderationFlag).set({ status: "resolved" }).where(eq(moderationFlag.id, flag!.id));
    await expectDenied(() => bookFor(ids.bookA), "staff_not_allowed", { type: "book", id: ids.bookA }, "staff-1");
  });

  it("can read a book while a flag on one of its assets is open", async () => {
    const [drawing] = await db
      .insert(asset)
      .values({ familyId: ids.famA, bookId: ids.bookA2, kind: "drawing", r2Key: "test/synthetic-drawing", contentType: "image/png" })
      .returning({ id: asset.id });
    await db.insert(moderationFlag).values({ familyId: ids.famA, assetId: drawing!.id, source: "image_moderation", category: "unsafe_image" });
    expect((await bookFor(ids.bookA2)).id).toBe(ids.bookA2);
  });
});

describe("audit rows hold IDs only", () => {
  it("never copy page text or nicknames into the metadata", async () => {
    const rows = await db.select().from(auditLog);
    expect(rows.length).toBeGreaterThan(0);
    const dump = JSON.stringify(rows);
    for (const content of ["Synthetic child text", "New synthetic text", "Kid A", "Overwrite", "Hijacked", "hash:synthetic"]) {
      expect(dump).not.toContain(content);
    }
  });
});

// Runs last: revoking consent changes family A for the rest of the file.
describe("revoking co-author consent", () => {
  it("ends the co-author's access at once", async () => {
    await revoke(db, ids.famA, "co_authors", ids.parentA);
    expect(await listBooksSharedWithMe(as(actors.coAuthorB))).toEqual([]);
    await expectDenied(() => getBook(as(actors.coAuthorB), ids.bookA), "consent_required", { type: "book", id: ids.bookA }, ids.parentB);
    expect((await getBook(as(actors.parentA), ids.bookA)).id).toBe(ids.bookA);
  });
});
