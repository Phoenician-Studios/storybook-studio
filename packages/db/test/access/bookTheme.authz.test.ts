import type { Actor } from "@storybook-studio/policy";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { AccessDeniedError, getCover, InvalidInputError, setBookTheme, type AccessContext, type Database } from "../../src/access";
import { auditLog, book, theme } from "../../src/schema";
import { localD1 } from "./d1";
import { actors, grant, ids, revoke, seed } from "./seed";

// The book's theme (SS-200), against a local D1: saved as `book.update` (the
// same people as the cover's words), read back through `getCover`
// (`book.read`). Only the theme's keys are stored. Synthetic data only.

let db: Database;
let dispose: () => Promise<void>;
const as = (actor: Actor): AccessContext => ({ db, actor });
const admin: Actor = { kind: "admin", staffId: "staff-1" };

const auditCount = async () => (await db.select({ id: auditLog.id }).from(auditLog)).length;
const storedThemes = () => db.select({ bookId: theme.bookId, fontKey: theme.fontKey, paletteKey: theme.paletteKey, borderKey: theme.borderKey }).from(theme);
const bookState = async (bookId: string) =>
  (await db.select({ status: book.status, revision: book.contentRevision }).from(book).where(eq(book.id, bookId)))[0];

async function expectDenied(run: () => Promise<unknown>, reason: string) {
  const before = await auditCount();
  const error = await run().then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(AccessDeniedError);
  expect((error as AccessDeniedError).reason).toBe(reason);
  expect(await auditCount()).toBe(before + 1);
}

beforeAll(async () => {
  ({ db, dispose } = await localD1());
  await seed(db);
});

afterAll(async () => {
  await dispose();
});

beforeEach(async () => {
  await db.delete(theme);
});

describe("setBookTheme", () => {
  it("lets the child writing the book pick a theme; only the theme's keys are stored, and the designer reads it back", async () => {
    expect((await getCover(as(actors.childA), ids.bookA)).themeId).toBe("night_sky");
    expect(await setBookTheme(as(actors.childA), ids.bookA, "sunrise")).toEqual({ bookId: ids.bookA, themeId: "sunrise" });
    expect(await storedThemes()).toEqual([{ bookId: ids.bookA, fontKey: "atkinson", paletteKey: "sunrise", borderKey: "dots" }]);
    expect((await getCover(as(actors.parentA), ids.bookA)).themeId).toBe("sunrise");
  });

  it("lets the family's parent change it: one row per book, replaced", async () => {
    await setBookTheme(as(actors.childA), ids.bookA, "sunrise");
    await setBookTheme(as(actors.parentA), ids.bookA, "berry");
    expect(await storedThemes()).toEqual([{ bookId: ids.bookA, fontKey: "atkinson", paletteKey: "berry", borderKey: "line" }]);
  });

  it("writes nothing when the pick is the theme the book already prints in, so the content revision stays put", async () => {
    const start = await bookState(ids.bookA);
    // No theme stored yet: the book prints in the default, so picking it changes nothing.
    await setBookTheme(as(actors.parentA), ids.bookA, "night_sky");
    expect(await storedThemes()).toHaveLength(0);
    expect((await bookState(ids.bookA))?.revision).toBe(start?.revision);
    await setBookTheme(as(actors.parentA), ids.bookA, "meadow");
    const afterChange = await bookState(ids.bookA);
    expect(afterChange?.revision).toBe((start?.revision ?? 0) + 1);
    await setBookTheme(as(actors.parentA), ids.bookA, "meadow");
    expect((await bookState(ids.bookA))?.revision).toBe(afterChange?.revision);
  });

  it("sends an approved book back to review when the theme changes", async () => {
    const was = (await bookState(ids.bookA))?.status ?? "draft";
    await db.update(book).set({ status: "approved" }).where(eq(book.id, ids.bookA));
    try {
      await setBookTheme(as(actors.parentA), ids.bookA, "marigold");
      expect((await bookState(ids.bookA))?.status).toBe("review");
    } finally {
      await db.update(book).set({ status: was }).where(eq(book.id, ids.bookA));
    }
  });

  it("refuses a theme that isn't in the catalog, saving nothing", async () => {
    for (const bad of ["neon", "", "NIGHT_SKY", "night_sky "]) {
      await expect(setBookTheme(as(actors.parentA), ids.bookA, bad)).rejects.toBeInstanceOf(InvalidInputError);
    }
    expect(await storedThemes()).toHaveLength(0);
  });

  it("denies other families, children who aren't writing the book, staff and missing books, saving nothing", async () => {
    await expectDenied(() => setBookTheme(as(actors.parentC), ids.bookA, "sunrise"), "outside_family");
    await expectDenied(() => setBookTheme(as(actors.childB), ids.bookA, "sunrise"), "outside_family");
    await expectDenied(() => setBookTheme(as(actors.siblingA), ids.bookA, "sunrise"), "not_a_contributor");
    await expectDenied(() => setBookTheme(as(admin), ids.bookA, "sunrise"), "staff_not_allowed");
    await expectDenied(() => setBookTheme(as(actors.parentA), "no-such-book", "sunrise"), "not_found");
    expect(await storedThemes()).toHaveLength(0);
  });

  it("denies the family's own child once parental consent is withdrawn", async () => {
    await revoke(db, ids.famA, "vpc", ids.parentA);
    try {
      await expectDenied(() => setBookTheme(as(actors.childA), ids.bookA, "sunrise"), "consent_required");
    } finally {
      await grant(db, ids.famA, ["vpc"], ids.parentA);
    }
    expect(await storedThemes()).toHaveLength(0);
  });
});
