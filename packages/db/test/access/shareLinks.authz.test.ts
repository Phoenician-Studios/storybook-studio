import { retentionPeriods, type Actor, type SystemActor, type VisitorActor } from "@storybook-studio/policy";
import { asc, eq, getTableColumns, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  AccessDeniedError,
  BookNeedsReviewError,
  createShareLink,
  getBookForReading,
  InvalidInputError,
  issueAssetDownloadUrl,
  listFamilyShareLinks,
  listPages,
  listShareLinks,
  maxShareLinksPerBook,
  NotedPicturesNotSeenError,
  openShareLink,
  purgeShareLinks,
  readSharedBook,
  readSignedMedia,
  revokeParentalConsent,
  revokeShareLink,
  setSeparateConsent,
  ShareLinkLimitError,
  ShareLinkUnavailableError,
  type AccessContext,
  type Database,
  type MediaBucket,
  type MediaContext,
  type ShareVisit,
} from "../../src/access";
import { aiVersion, asset, auditLog, book, consentRecord, cover, family, moderationFlag, page, shareLink, shareLinkView } from "../../src/schema";
import { maxMinuteRowsPerLink, maxRecentShareViews } from "../../src/access/shareLinkViews";
import { localD1 } from "./d1";
import { actors, grant, ids, parent, seed } from "./seed";

// Family share links (SS-103) on a local D1 and R2: only the family's parent
// with the grown-up PIN, VPC and the share_links consent makes one, and only
// for an approved book nothing holds; the holder sees that one shared copy and
// nothing else, until it runs out, is turned off, loses its consent or the
// book changes. Synthetic data only; the "pictures" are a few bytes.

let db: Database;
let bucket: MediaBucket;
let dispose: () => Promise<void>;
const as = (actor: Actor): AccessContext => ({ db, actor });
const parentA = parent(ids.parentA, ids.famA, true);
const parentC = parent(ids.parentC, ids.famC, true);
const retentionJob: SystemActor = { kind: "system", job: "retention" };
const secret = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))));
let now = Date.now();
const media = (): MediaContext => ({ bucket, signingSecret: secret, now: () => now });
const day = 86_400_000;
const minute = 60_000;
const phone: ShareVisit = { device: "phone", browser: "safari", refresh: false };
const toMinute = (ms: number) => new Date(Math.floor(ms / minute) * minute);

const make = (extra: object = {}, bookId: string = ids.bookA) => createShareLink(as(parentA), bookId, { ownWorkAttested: true, ...extra }, now);
const secretOf = (link: { readonly path: string }) => link.path.replace("/share/", "");
const open = (link: { readonly path: string }) => openShareLink(db, secretOf(link), now);
async function read(link: { readonly path: string }, options = {}, visit: ShareVisit = phone) {
  const opened = await open(link);
  return opened === null ? null : readSharedBook(as(opened.actor), media(), visit, options);
}
const auditRows = (action: string) => db.select().from(auditLog).where(eq(auditLog.action, action));
const approve = () => db.update(book).set({ status: "approved" }).where(eq(book.id, ids.bookA));
const write = (pageId: string, text: string) => db.update(page).set({ text }).where(eq(page.id, pageId));

async function expectDenied(run: () => Promise<unknown>, reason: string) {
  const error = await run().then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(AccessDeniedError);
  expect((error as AccessDeniedError).reason).toBe(reason);
}

async function picture(values: Partial<typeof asset.$inferInsert> = {}): Promise<string> {
  const id = crypto.randomUUID();
  const r2Key = `media/${crypto.randomUUID()}`;
  await bucket.put(r2Key, new Uint8Array([1, 2, 3]).buffer, { httpMetadata: { contentType: "image/png" }, onlyIf: { etagDoesNotMatch: "*" } });
  await db.insert(asset).values({ id, familyId: ids.famA, bookId: ids.bookA, kind: "drawing", status: "ready", r2Key, contentType: "image/png", createdByChildProfileId: ids.childA, ...values });
  return id;
}
const draw = (pageId: string, assetId: string) => db.update(page).set({ drawingAssetId: assetId }).where(eq(page.id, pageId));
const fetchPicture = (url: string | null | undefined) => readSignedMedia(db, media(), (url ?? "").replace("/media/", ""));

beforeAll(async () => {
  ({ db, bucket, dispose } = await localD1());
  await seed(db);
}, 60_000);

afterAll(async () => {
  await dispose();
});

beforeEach(async () => {
  now = Date.now();
  await db.delete(shareLink);
  await db.delete(moderationFlag);
  await db.delete(aiVersion);
  await db.delete(cover);
  await db.update(page).set({ drawingAssetId: null, layout: "picture_top" }).where(eq(page.bookId, ids.bookA));
  await db.delete(asset);
  await write(ids.childPage, "Synthetic child text");
  await write(ids.coAuthorPage, "Synthetic adult text");
  await db.update(family).set({ legalHold: false });
  await db.delete(consentRecord).where(eq(consentRecord.familyId, ids.famA));
  await grant(db, ids.famA, ["vpc", "co_authors", "share_links"], ids.parentA);
  await db.update(book).set({ title: "Synthetic Book A", reviewHold: null, originalArtSpread: false }).where(eq(book.id, ids.bookA));
  await approve();
  await db.delete(auditLog);
});

describe("createShareLink", () => {
  it("allowed: the parent with the PIN gets an unguessable link that runs out by default; only its hash is stored", async () => {
    const link = await make();
    expect(link.path).toMatch(/^\/share\/[A-Za-z0-9_-]{43}$/);
    expect(retentionPeriods.shareLinkDays).toBe(7);
    expect(link.expiresAt.getTime()).toBe(now + 7 * day);
    const [row] = await db.select().from(shareLink);
    expect(row).toMatchObject({ id: link.id, familyId: ids.famA, bookId: ids.bookA, revokedAt: null });
    expect(row!.tokenHash).toMatch(/^[0-9a-f]{64}$/);
    // Neither the row nor the audit log holds the secret or the book's words.
    const audit = await auditRows("share_link.created");
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ actorId: ids.parentA, familyId: ids.famA, resourceId: link.id, metadata: { bookId: ids.bookA, ownWorkAttested: true } });
    for (const stored of [JSON.stringify(row), JSON.stringify(audit)]) {
      expect(stored).not.toContain(secretOf(link));
      expect(stored).not.toContain("Synthetic");
    }
    expect(JSON.stringify(audit)).not.toContain(row!.tokenHash);
    expect(secretOf(await make())).not.toBe(secretOf(link));
  });

  it.each([
    ["no grown-up PIN", actors.parentA, "grown_up_pin_required"],
    ["the child", actors.childA, "child_not_allowed"],
    ["an invited co-author", { ...actors.coAuthorB, grownUpPinVerified: true }, "co_author_not_allowed"],
    ["another family's parent", parentC, "outside_family"],
    ["another family's child", actors.childB, "outside_family"],
    ["someone holding a share link", { kind: "visitor", shareLinkId: "any" } satisfies VisitorActor, "visitor_not_allowed"],
  ] as const)("denied: %s", async (_who, actor, reason) => {
    await expectDenied(() => createShareLink(as(actor), ids.bookA, { ownWorkAttested: true }), reason);
    expect(await db.select().from(shareLink)).toHaveLength(0);
    expect(await auditRows("authz.denied")).toHaveLength(1);
  });

  it("denied: without the separate share_links consent, which VPC never includes, and for a missing book", async () => {
    await db.delete(consentRecord).where(eq(consentRecord.purpose, "share_links"));
    await expectDenied(() => make(), "consent_required");
    await expectDenied(() => make({}, "no-such-book"), "not_found");
  });

  it.each(["draft", "review"] as const)("refused: a book in %s", async (status) => {
    await db.update(book).set({ status }).where(eq(book.id, ids.bookA));
    await expect(make()).rejects.toBeInstanceOf(ShareLinkUnavailableError);
  });

  it("refused: without the parent's own-work confirmation", async () => {
    await expect(make({ ownWorkAttested: false })).rejects.toBeInstanceOf(InvalidInputError);
  });

  it("refused: an open flag, even one the parent kept for their private print, and a staff hold", async () => {
    await db.insert(moderationFlag).values({
      familyId: ids.famA, bookId: ids.bookA, pageId: ids.childPage, source: "text_filter", category: "personal_info", field: "page_text",
      keptForPrintBy: ids.parentA, keptForPrintAt: new Date(now), keptForPrintRevision: 0,
    });
    await expect(make()).rejects.toBeInstanceOf(BookNeedsReviewError);
    await db.delete(moderationFlag);
    await db.update(book).set({ reviewHold: "needs_review" }).where(eq(book.id, ids.bookA));
    await expect(make()).rejects.toBeInstanceOf(BookNeedsReviewError);
    expect(await db.select().from(shareLink)).toHaveLength(0);
  });

  it("refused: a hidden picture; and an unchecked one while pictures must pass", async () => {
    await draw(ids.childPage, await picture());
    await approve();
    await expect(make({ picturesMustPass: true })).rejects.toBeInstanceOf(BookNeedsReviewError);
    await expect(make()).resolves.toMatchObject({ path: expect.any(String) });
    await db.update(asset).set({ moderationStatus: "blocked" });
    await approve();
    await expect(make()).rejects.toBeInstanceOf(BookNeedsReviewError);
  });

  it("refused until the parent was shown every picture noted for them (SS-205)", async () => {
    const noted = await picture({ moderationStatus: "passed", moderationNote: "fantasy_violence" });
    await draw(ids.childPage, noted);
    await approve();
    await expect(make()).rejects.toBeInstanceOf(NotedPicturesNotSeenError);
    await expect(make({ seenNotedPictures: ["another"] })).rejects.toBeInstanceOf(NotedPicturesNotSeenError);
    await expect(make({ seenNotedPictures: [noted] })).resolves.toBeDefined();
  });

  it("refused: a family on legal hold, with the same generic error as any other reason", async () => {
    await db.update(family).set({ legalHold: true }).where(eq(family.id, ids.famA));
    await expect(make()).rejects.toBeInstanceOf(ShareLinkUnavailableError);
  });

  it("refused past the limit of working links, also when asked for at once", async () => {
    const results = await Promise.allSettled(Array.from({ length: maxShareLinksPerBook + 2 }, () => make()));
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(maxShareLinksPerBook);
    for (const r of results) if (r.status === "rejected") expect(r.reason).toBeInstanceOf(ShareLinkLimitError);
    const [first] = await listShareLinks(as(parentA), ids.bookA, now);
    await revokeShareLink(as(parentA), ids.bookA, first!.id, now);
    await expect(make()).resolves.toBeDefined();
  });
});

describe("opening a link", () => {
  it("allowed: whoever holds it sees the book's pages and nickname credits, and nothing that identifies the family", async () => {
    const link = await make();
    const view = await read(link);
    expect(view).toMatchObject({
      title: "Synthetic Book A",
      creditLine: "Story by Kid A and A grown-up",
      pages: [
        { layout: "picture_top", text: "Synthetic child text", pictureUrl: null, ai: false },
        { layout: "picture_top", text: "Synthetic adult text", pictureUrl: null, ai: false },
      ],
      originalArt: [],
      picturesExpireAt: null,
    });
    const sent = JSON.stringify(view);
    for (const id of [ids.famA, ids.bookA, ids.childPage, ids.childA, ids.parentA, "Parent A", "example.test", "5-8", "avatar-fox"]) expect(sent).not.toContain(id);
  });

  it("denied: made-up, malformed and missing secrets, without filling the audit log", async () => {
    await make();
    for (const guess of ["A".repeat(43), "", "short", `${"A".repeat(43)}x`, "../etc", null, 7]) expect(await openShareLink(db, guess, now)).toBeNull();
    const [row] = await db.select().from(shareLink);
    // The stored hash and the row's ID open nothing.
    expect(await openShareLink(db, row!.tokenHash, now)).toBeNull();
    expect(await openShareLink(db, row!.id, now)).toBeNull();
    expect(await auditRows("authz.denied")).toHaveLength(0);
  });

  it("denied: after it runs out", async () => {
    const link = await make();
    const opened = await open(link);
    now = link.expiresAt.getTime() - 1;
    expect(await open(link)).not.toBeNull();
    now = link.expiresAt.getTime();
    expect(await open(link)).toBeNull();
    // A visitor who was already in can't read on either.
    await expectDenied(() => readSharedBook(as(opened!.actor), media(), phone), "share_link_expired");
  });

  it("view-only: the holder can't reach the book, its pages or files, another link, or any other action", async () => {
    const opened = await open(await make());
    const visitor = as(opened!.actor);
    await expectDenied(() => getBookForReading(visitor, ids.bookA), "visitor_not_allowed");
    await expectDenied(() => listPages(visitor, ids.bookA), "visitor_not_allowed");
    await expectDenied(() => listShareLinks(visitor, ids.bookA), "visitor_not_allowed");
    const drawing = await picture();
    await expectDenied(() => issueAssetDownloadUrl(visitor, media(), drawing), "visitor_not_allowed");
    // Cross-family: a parent, a child or a made-up visitor can't read a shared copy by actor alone.
    for (const actor of [parentA, parentC, actors.childB]) await expectDenied(() => readSharedBook(as(actor), media(), phone), "not_found");
    await expectDenied(() => readSharedBook(as({ kind: "visitor", shareLinkId: "made-up" }), media(), phone), "not_found");
  });

  it("shows nothing once the book changes, also after it is approved again: that needs a new link", async () => {
    const link = await make();
    await write(ids.childPage, "Changed synthetic text");
    expect(await read(link)).toBeNull();
    await approve();
    expect(await read(link)).toBeNull();
    expect(await listShareLinks(as(parentA), ids.bookA, now)).toMatchObject([{ id: link.id, working: false }]);
    expect((await read(await make()))?.pages[0]?.text).toBe("Changed synthetic text");
  });

  it("shows nothing while the book is held: a flag, a staff hold, a legal hold, or a picture that must pass", async () => {
    await draw(ids.childPage, await picture());
    await approve();
    const link = await make();
    expect(await read(link)).not.toBeNull();
    expect(await read(link, { picturesMustPass: true })).toBeNull();
    await db.insert(moderationFlag).values({ id: "flag-share", familyId: ids.famA, bookId: ids.bookA, source: "user_report", category: "other" });
    expect(await read(link)).toBeNull();
    await db.delete(moderationFlag);
    await db.update(book).set({ reviewHold: "blocked" }).where(eq(book.id, ids.bookA));
    expect(await read(link)).toBeNull();
    await db.update(book).set({ reviewHold: null }).where(eq(book.id, ids.bookA));
    await db.update(family).set({ legalHold: true }).where(eq(family.id, ids.famA));
    expect(await read(link)).toBeNull();
    await db.update(family).set({ legalHold: false }).where(eq(family.id, ids.famA));
    expect(await read(link)).not.toBeNull();
  });
});

describe("what the shared copy leaves out", () => {
  it("names the book by its cover title for the visitor, masked, and in the family's list (SS-219)", async () => {
    await db.insert(cover).values({ bookId: ids.bookA, title: "Synthetic Cover" });
    await approve();
    expect((await read(await make()))?.title).toBe("Synthetic Cover");
    expect((await listFamilyShareLinks(as(parentA), ids.famA, now)).map((l) => l.bookTitle)).toEqual(["Synthetic Cover"]);
    await db.update(cover).set({ title: "The Tale of Emma Testperson" });
    await approve();
    // A reviewer let the name through; the visitor still doesn't see it.
    await expect(make()).rejects.toBeInstanceOf(BookNeedsReviewError);
    await db.update(moderationFlag).set({ status: "dismissed", resolvedBy: "staff-1", resolvedAt: new Date(Date.now() + 60_000) });
    await approve();
    expect((await read(await make()))?.title).toBe("(private)");
  });

  it("masks personal details in the title and the words, though a reviewer let them through; the family's copy stays as written", async () => {
    const words = "Pip waved. Pip lives at 42 Example Lane. The end.";
    await write(ids.childPage, words);
    await db.update(book).set({ title: "The Tale of Emma Testperson" }).where(eq(book.id, ids.bookA));
    await approve();
    // The first try flags them; a reviewer then clears both flags.
    await expect(make()).rejects.toBeInstanceOf(BookNeedsReviewError);
    await db.update(moderationFlag).set({ status: "dismissed", resolvedBy: "staff-1", resolvedAt: new Date(Date.now() + 60_000) });
    await approve();
    const view = await read(await make());
    expect(view?.title).toBe("(private)");
    expect(view?.pages[0]?.text).toBe("Pip waved. (private) The end.");
    const [own] = await db.select({ text: page.text }).from(page).where(eq(page.id, ids.childPage));
    expect(own?.text).toBe(words);
  });

  it("sends only what each layout shows: no picture behind a words-only page, no words behind an all-picture page", async () => {
    await draw(ids.childPage, await picture());
    await draw(ids.coAuthorPage, await picture());
    await db.update(page).set({ layout: "text_only" }).where(eq(page.id, ids.childPage));
    await db.update(page).set({ layout: "full_bleed" }).where(eq(page.id, ids.coAuthorPage));
    await approve();
    const view = await read(await make());
    expect(view?.pages).toMatchObject([
      { text: "Synthetic child text", pictureUrl: null },
      { text: "", pictureUrl: expect.stringMatching(/^\/media\//) },
    ]);
  });

  it("labels an AI version, and shows the first drawings only when the parent chose the Original art spread", async () => {
    const original = await picture();
    const polished = await picture({ moderationStatus: "passed" });
    await draw(ids.childPage, original);
    const at = new Date();
    await db.insert(aiVersion).values({
      id: crypto.randomUUID(), familyId: ids.famA, bookId: ids.bookA, pageId: ids.childPage, slot: "drawing", assetId: polished, sourceAssetId: original,
      feature: "magic_polish", provider: "synthetic", model: "synthetic-image-model", generatedAt: at, chosenAt: at, idleSince: at, createdAt: at,
    });
    await approve();
    const plain = await read(await make());
    expect(plain).toMatchObject({ creditLine: expect.stringContaining("polished with AI helpers"), originalArt: [] });
    expect(plain?.pages[0]).toMatchObject({ ai: true });
    await db.update(book).set({ originalArtSpread: true }).where(eq(book.id, ids.bookA));
    await approve();
    expect((await read(await make()))?.originalArt).toMatchObject([{ page: 1, pictureUrl: expect.stringMatching(/^\/media\//) }]);
  });
});

describe("a shared picture's URL", () => {
  async function shared() {
    await draw(ids.childPage, await picture());
    await approve();
    const link = await make();
    const view = await read(link);
    return { link, url: view?.pages[0]?.pictureUrl, view };
  }

  it("serves the picture while the link works, for minutes only", async () => {
    const { url, view } = await shared();
    expect((await fetchPicture(url)).ok).toBe(true);
    expect(view!.picturesExpireAt!.getTime()).toBe(now + 5 * 60_000);
    now += 5 * 60_000;
    expect(await fetchPicture(url)).toMatchObject({ ok: false, status: 404 });
  });

  it("stops at once when the link is turned off, the consent is withdrawn or the book changes", async () => {
    const first = await shared();
    await revokeShareLink(as(parentA), ids.bookA, first.link.id, now);
    expect(await fetchPicture(first.url)).toMatchObject({ ok: false, status: 404 });
    const second = await shared();
    await write(ids.coAuthorPage, "Another synthetic change");
    expect(await fetchPicture(second.url)).toMatchObject({ ok: false, status: 404 });
    const third = await shared();
    expect((await fetchPicture(third.url)).ok).toBe(true);
    await setSeparateConsent(as(parentA), ids.famA, { purpose: "share_links", granted: false, noticeVersion: "test-1" });
    expect(await fetchPicture(third.url)).toMatchObject({ ok: false, status: 404 });
  });
});

describe("listShareLinks and revokeShareLink", () => {
  it("allowed: the parent, without the PIN and without any consent, sees and turns off a link; the list never holds the link", async () => {
    const link = await make();
    await db.delete(consentRecord).where(eq(consentRecord.familyId, ids.famA));
    const listed = await listShareLinks(as(actors.parentA), ids.bookA, now);
    expect(listed).toEqual([{ id: link.id, createdAt: new Date(now), expiresAt: link.expiresAt, working: true, views: 0, automatedViews: 0, recentViews: [] }]);
    await revokeShareLink(as(actors.parentA), ids.bookA, link.id, now);
    await grant(db, ids.famA, ["vpc", "share_links"], ids.parentA);
    expect(await open(link)).toBeNull();
    expect(await listShareLinks(as(actors.parentA), ids.bookA, now)).toEqual([]);
    // Again changes nothing and adds no second audit row.
    await revokeShareLink(as(actors.parentA), ids.bookA, link.id, now + 5);
    expect(await auditRows("share_link.revoked")).toHaveLength(1);
    expect((await db.select().from(shareLink))[0]?.revokedAt).toEqual(new Date(now));
  });

  it("a visitor already in is refused once the link is turned off", async () => {
    const link = await make();
    const opened = await open(link);
    await revokeShareLink(as(parentA), ids.bookA, link.id, now);
    await expectDenied(() => readSharedBook(as(opened!.actor), media(), phone), "share_link_revoked");
  });

  it.each([
    ["the child", actors.childA, "child_not_allowed"],
    ["an invited co-author", actors.coAuthorB, "co_author_not_allowed"],
    ["another family's parent", parentC, "outside_family"],
    ["another family's child", actors.childB, "outside_family"],
    ["a staff member viewing the app as the parent", { ...actors.parentA, staffView: { staffId: "staff-1", viewId: "view-1" } }, "view_only"],
  ] as const)("denied: %s", async (_who, actor, reason) => {
    const link = await make();
    await expectDenied(() => listShareLinks(as(actor), ids.bookA), reason);
    await expectDenied(() => revokeShareLink(as(actor), ids.bookA, link.id), reason);
    expect(await open(link)).not.toBeNull();
  });

  it("denied: a link named under another book, or one that doesn't exist", async () => {
    const link = await make();
    await expectDenied(() => revokeShareLink(as(parentA), ids.bookA2, link.id), "not_found");
    await expectDenied(() => revokeShareLink(as(parentA), ids.bookA, "no-such-link"), "not_found");
    expect(await open(link)).not.toBeNull();
  });
});

describe("the view log (SS-105)", () => {
  const log = () => db.select().from(shareLinkView).orderBy(asc(shareLinkView.viewedAt), asc(shareLinkView.device));
  const listed = async () => (await listShareLinks(as(actors.parentA), ids.bookA, now))[0]!;
  const desktop: ShareVisit = { device: "desktop", browser: "chrome", refresh: false };

  it("holds the link, the minute, the kind of device, the browser family and a count, and nothing about the visitor", async () => {
    const link = await make();
    await read(link);
    expect(await log()).toEqual([{ shareLinkId: link.id, viewedAt: toMinute(now), device: "phone", browser: "safari", views: 1 }]);
    // A new column needs a product and legal decision first.
    expect(Object.keys(getTableColumns(shareLinkView)).sort()).toEqual(["browser", "device", "shareLinkId", "viewedAt", "views"]);
    for (const bad of [{ device: "192.0.2.7" }, { browser: "Mozilla/5.0" }]) {
      await expect(read(link, {}, { ...phone, ...bad } as unknown as ShareVisit)).rejects.toBeInstanceOf(InvalidInputError);
    }
  });

  it("allowed: the parent sees, without the PIN, how often each link was opened and when lately", async () => {
    const link = await make();
    const start = now;
    for (let i = 0; i < maxRecentShareViews + 2; i++) {
      now = start + i * minute;
      await read(link);
    }
    await read(link);
    await read(link, {}, { device: "automated", browser: "other", refresh: false });
    const view = await listed();
    expect(view).toMatchObject({ id: link.id, views: maxRecentShareViews + 3, automatedViews: 1 });
    expect(view.recentViews).toHaveLength(maxRecentShareViews);
    expect(view.recentViews[0]).toEqual({ viewedAt: toMinute(now), device: "phone", browser: "safari", views: 2 });
    expect(view.recentViews[1]!.viewedAt).toEqual(toMinute(now - minute));
  });

  it("counts every open: reloading, and opens at the same moment, add to one row", async () => {
    const link = await make();
    await Promise.all(Array.from({ length: 8 }, () => read(link)));
    await read(link, {}, desktop);
    expect((await log()).map((r) => [r.device, r.views])).toEqual([["desktop", 1], ["phone", 8]]);
    expect((await listed()).views).toBe(9);
  });

  it("a flood can't fill the log or hide a later view: past the limit, views are kept to the hour", async () => {
    const link = await make();
    await db.run(sql`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${maxMinuteRowsPerLink})
      INSERT INTO share_link_view SELECT ${link.id}, ${now - 2 * day} + i * ${minute}, 'phone', 'safari', 1 FROM n`);
    const hour = 60 * minute;
    now = Math.floor(now / hour) * hour + 5 * minute;
    await read(link, {}, desktop);
    now += 10 * minute;
    await read(link, {}, desktop);
    expect((await log()).filter((r) => r.device === "desktop")).toMatchObject([{ viewedAt: new Date(Math.floor(now / hour) * hour), views: 2 }]);
    expect((await listed()).views).toBe(maxMinuteRowsPerLink + 2);
  });

  it("the open page's own refresh isn't another view, but can't be used to read unseen", async () => {
    const link = await make();
    const refresh = { ...phone, refresh: true };
    // Claimed by a request with no view behind it: that is a view.
    await read(link, {}, refresh);
    expect((await listed()).views).toBe(1);
    now += 4 * minute;
    await read(link, {}, refresh);
    expect((await listed()).views).toBe(1);
    await read(link, {}, { ...desktop, refresh: true });
    expect((await listed()).views).toBe(2);
    now += day;
    await read(link, {}, refresh);
    expect((await listed()).views).toBe(3);
  });

  it("records nothing when nothing is shown: a link that is off, ran out, or whose book changed", async () => {
    const off = await make();
    const opened = await open(off);
    await revokeShareLink(as(parentA), ids.bookA, off.id, now);
    await expectDenied(() => readSharedBook(as(opened!.actor), media(), phone), "share_link_revoked");
    const changed = await make();
    await write(ids.childPage, "Changed synthetic text");
    expect(await read(changed)).toBeNull();
    expect(await log()).toHaveLength(0);
  });

  it("never shows the book when the view can't be recorded", async () => {
    const link = await make();
    await db.run(sql`CREATE TRIGGER synthetic_outage BEFORE INSERT ON share_link_view BEGIN SELECT RAISE(ABORT, 'synthetic outage'); END`);
    try {
      await expect(read(link)).rejects.toThrow();
    } finally {
      await db.run(sql`DROP TRIGGER synthetic_outage`);
    }
  });

  it("goes with its link: the hourly clean-up after it is turned off or runs out, and the book's deletion", async () => {
    const off = await make();
    await read(off);
    await revokeShareLink(as(parentA), ids.bookA, off.id, now);
    await purgeShareLinks(as(retentionJob), new Date(now));
    expect(await log()).toHaveLength(0);
    const expired = await make();
    await read(expired);
    await purgeShareLinks(as(retentionJob), new Date(now));
    expect(await log()).toHaveLength(1);
    await purgeShareLinks(as(retentionJob), new Date(now + 7 * day));
    expect(await log()).toHaveLength(0);
    await db.insert(book).values({ id: "book-viewed", familyId: ids.famA, title: "Synthetic", mode: "parent", status: "approved" });
    await read(await make({}, "book-viewed"));
    expect(await log()).toHaveLength(1);
    await db.delete(book).where(eq(book.id, "book-viewed"));
    expect(await log()).toHaveLength(0);
  });

  it("stays while the family is on legal hold, with its link", async () => {
    const link = await make();
    await read(link);
    await revokeShareLink(as(parentA), ids.bookA, link.id, now);
    await db.update(family).set({ legalHold: true }).where(eq(family.id, ids.famA));
    await purgeShareLinks(as(retentionJob), new Date(now));
    expect(await log()).toHaveLength(1);
  });
});

describe("listFamilyShareLinks (SS-105)", () => {
  it("allowed: the family's parent, without the PIN or a consent, sees every working link with its book and its own views; never the secret", async () => {
    const first = await make();
    now += minute;
    const second = await make();
    await read(second);
    const off = await make();
    await revokeShareLink(as(parentA), ids.bookA, off.id, now);
    const links = await listFamilyShareLinks(as(actors.parentA), ids.famA, now);
    expect(links).toMatchObject([
      { id: second.id, bookId: ids.bookA, bookTitle: "Synthetic Book A", working: true, views: 1 },
      { id: first.id, views: 0, recentViews: [] },
    ]);
    const [row] = await db.select().from(shareLink).where(eq(shareLink.id, second.id));
    for (const hidden of [secretOf(second), row!.tokenHash]) expect(JSON.stringify(links)).not.toContain(hidden);
    expect(await listFamilyShareLinks(as(actors.parentA), ids.famA, now + 8 * day)).toEqual([]);
  });

  it.each([
    ["another family's parent, with the PIN", parentC, "outside_family"],
    ["another family's child", actors.childB, "outside_family"],
    ["an invited co-author", actors.coAuthorB, "outside_family"],
    ["the child", actors.childA, "child_not_allowed"],
    ["a staff member viewing the app as the parent", { ...actors.parentA, staffView: { staffId: "staff-1", viewId: "view-1" } }, "view_only"],
    ["whoever holds a link", { kind: "visitor", shareLinkId: "any" }, "visitor_not_allowed"],
  ] as const)("denied: %s", async (_who, actor, reason) => {
    await read(await make());
    await expectDenied(() => listFamilyShareLinks(as(actor), ids.famA, now), reason);
  });

  it("never mixes families: another family's own list doesn't hold this one's links", async () => {
    await read(await make());
    expect(await listFamilyShareLinks(as(parentC), ids.famC, now)).toEqual([]);
    await expectDenied(() => listFamilyShareLinks(as(parentC), "no-such-family", now), "outside_family");
  });
});

describe("withdrawing consent, and deleting", () => {
  it("turning the share_links toggle off ends every link of the family; turning it on again brings none back", async () => {
    const links = [await make(), await make()];
    await setSeparateConsent(as(parentA), ids.famA, { purpose: "share_links", granted: false, noticeVersion: "test-1" });
    for (const link of links) expect(await open(link)).toBeNull();
    expect((await db.select().from(shareLink)).every((row) => row.revokedAt !== null)).toBe(true);
    await setSeparateConsent(as(parentA), ids.famA, { purpose: "share_links", granted: true, noticeVersion: "test-1" });
    for (const link of links) expect(await open(link)).toBeNull();
  });

  it("withdrawing VPC ends every link; another consent leaves them alone", async () => {
    const link = await make();
    await setSeparateConsent(as(parentA), ids.famA, { purpose: "co_authors", granted: false, noticeVersion: "test-1" });
    expect(await open(link)).not.toBeNull();
    await revokeParentalConsent(as(parentA), ids.famA);
    expect(await open(link)).toBeNull();
    expect((await db.select().from(shareLink))[0]?.revokedAt).not.toBeNull();
  });

  it("deleting the book deletes its links", async () => {
    await db.insert(book).values({ id: "book-gone", familyId: ids.famA, title: "Synthetic", mode: "parent", status: "approved" });
    const link = await make({}, "book-gone");
    expect(await open(link)).not.toBeNull();
    await db.delete(book).where(eq(book.id, "book-gone"));
    expect(await db.select().from(shareLink)).toHaveLength(0);
    expect(await open(link)).toBeNull();
  });
});

describe("purgeShareLinks", () => {
  const idsLeft = async () => (await db.select({ id: shareLink.id }).from(shareLink).orderBy(asc(shareLink.id))).map((r) => r.id);

  it("allowed: the retention job deletes links that ran out, were turned off or are of an older version, and keeps a working one", async () => {
    await write(ids.childPage, "An older synthetic version");
    await approve();
    await make(); // of a version the next line replaces
    await write(ids.childPage, "The synthetic version now");
    await approve();
    const revoked = await make();
    await revokeShareLink(as(parentA), ids.bookA, revoked.id, now);
    await createShareLink(as(parentA), ids.bookA, { ownWorkAttested: true }, now - 8 * day); // ran out yesterday
    const working = await make();
    expect(await purgeShareLinks(as(retentionJob), new Date(now))).toEqual({ deleted: 3, held: 0 });
    expect(await idsLeft()).toEqual([working.id]);
    expect(await purgeShareLinks(as(retentionJob), new Date(now + 7 * day))).toEqual({ deleted: 1, held: 0 });
  });

  it("keeps the record of a family on legal hold; the link still doesn't work", async () => {
    const link = await make();
    await revokeShareLink(as(parentA), ids.bookA, link.id, now);
    await db.update(family).set({ legalHold: true }).where(eq(family.id, ids.famA));
    expect(await purgeShareLinks(as(retentionJob), new Date(now))).toEqual({ deleted: 0, held: 1 });
    expect(await open(link)).toBeNull();
  });

  it("denied: a parent of any family, and any other job", async () => {
    const link = await make();
    await revokeShareLink(as(parentA), ids.bookA, link.id, now);
    for (const actor of [parentA, parentC]) await expectDenied(() => purgeShareLinks(as(actor)), "system_only");
    await expectDenied(() => purgeShareLinks(as({ kind: "system", job: "print" })), "system_not_allowed");
    expect(await idsLeft()).toEqual([link.id]);
  });
});
