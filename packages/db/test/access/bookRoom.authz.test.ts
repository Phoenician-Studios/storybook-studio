import { and, eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AccessDeniedError,
  createChildProfile,
  createParentAuth,
  deleteChildProfile,
  signInChild,
  startKidMode,
  type Database,
  type MediaBucket,
  type OutgoingEmail,
  type ParentAuth,
  type ParentAuthConfig,
} from "../../src/access";
import {
  BookRoomSessionEndedError,
  checkBookRoomAccess,
  openBookRoom,
  purgeDeletedBookRooms,
  writeBackPageText,
  type BookRoomPurger,
  type BookRoomTicket,
} from "../../src/access/bookRoom";
import { auditLog, book, bookRoomDeletion, contributor, family, page, parentUser } from "../../src/schema";
import { localD1 } from "./d1";
import { expectNoText } from "./noContent";
import { grant, parent, revoke } from "./seed";

// The live editing room's data access (SS-121), through Better Auth's real
// session cookies on a local D1: opening a room (the WebSocket upgrade), the
// re-checks while a socket stays open, the write-back of a page's words, and
// the nightly wipe of deleted books' rooms (the outbox the D1 triggers fill).
// Allowed, denied and cross-family cases. Synthetic data only.

const origin = "http://localhost:3000";
const outbox: OutgoingEmail[] = [];

let db: Database;
let bucket: MediaBucket;
let dispose: () => Promise<void>;
let auth: ParentAuth;

const config: ParentAuthConfig = {
  appEnv: "local",
  baseURL: origin,
  secret: "synthetic-test-secret-at-least-32-characters-long",
  turnstileSecretKey: "synthetic-turnstile-secret",
  turnstileAllowedHostnames: [],
  email: {
    send: async (message) => {
      outbox.push(message);
    },
  },
};

const realFetch = globalThis.fetch;

beforeAll(async () => {
  ({ db, bucket, dispose } = await localD1());
  auth = createParentAuth(db, config);
});

afterAll(async () => {
  await dispose();
});

beforeEach(() => {
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.startsWith("https://challenges.cloudflare.com/turnstile/v0/siteverify")) {
      return Response.json({ success: true, hostname: "app.example.test", "error-codes": [] });
    }
    return realFetch(input, init);
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

let ip = 0;
function post(path: string, body: unknown, cookie?: string): Request {
  const headers = new Headers({ "content-type": "application/json", origin, "x-captcha-response": "turnstile-pass" });
  headers.set("x-forwarded-for", `198.51.100.${(ip++ % 250) + 1}`);
  if (cookie) headers.set("cookie", cookie);
  return new Request(`${origin}/api/auth${path}`, { method: "POST", headers, body: JSON.stringify(body) });
}

const password = "correct horse battery";
const h = (cookie: string) => new Headers({ cookie });

async function signIn(email: string): Promise<string> {
  const response = await auth.handler(post("/sign-in/email", { email, password }));
  expect(response.status).toBe(200);
  return response.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");
}

let n = 0;

/**
 * A verified parent with VPC, one child and one book with two pages: one
 * credited to the child, one to the parent. Returns the session cookie.
 */
async function familyWithBook() {
  const email = `room-${n++}@example.test`;
  expect((await auth.handler(post("/sign-up/email", { name: "Synthetic Parent", email, password }))).status).toBe(200);
  const link = [...outbox].reverse().find((m) => m.to === email)?.text.match(/https?:\/\/\S+/)?.[0];
  if (!link) throw new Error("No verification link");
  await auth.handler(new Request(link, { headers: { origin } }));
  const cookie = await signIn(email);
  const [row] = await db.select().from(parentUser).where(eq(parentUser.email, email));
  if (!row) throw new Error("No parent row");
  const { id: parentUserId, familyId } = row;
  await grant(db, familyId, ["vpc"], parentUserId);
  const kid = await createChildProfile({ db, actor: parent(parentUserId, familyId, true) }, familyId, {
    nickname: "Kid Room",
    ageBand: "5-8",
    avatar: "avatar-fox",
    pin: "2468",
    aiLevel: "off",
  });
  const bookId = crypto.randomUUID();
  const childContrib = crypto.randomUUID();
  const parentContrib = crypto.randomUUID();
  await db.insert(book).values({ id: bookId, familyId, title: "Synthetic Room Book", mode: "co" });
  await db.insert(contributor).values([
    { id: childContrib, bookId, childProfileId: kid.id, role: "writer" },
    { id: parentContrib, bookId, parentUserId, role: "writer" },
  ]);
  const childPageId = crypto.randomUUID();
  const parentPageId = crypto.randomUUID();
  await db.insert(page).values([
    { id: childPageId, bookId, position: 0, text: "Synthetic first words", writerContributorId: childContrib },
    { id: parentPageId, bookId, position: 1, text: "", writerContributorId: parentContrib },
  ]);
  return { email, cookie, parentUserId, familyId, childId: kid.id, bookId, childPageId, parentPageId };
}

async function denials(familyId: string) {
  return db.select().from(auditLog).where(and(eq(auditLog.familyId, familyId), eq(auditLog.action, "authz.denied")));
}

describe("openBookRoom", () => {
  it("allowed: the family's parent gets a ticket, may edit, and gets the pages in order", async () => {
    const fam = await familyWithBook();
    const { ticket, access } = await openBookRoom(auth, db, h(fam.cookie), fam.bookId);
    expect(ticket.actor).toMatchObject({ kind: "parent", parentUserId: fam.parentUserId, familyId: fam.familyId });
    expect(typeof ticket.sessionId).toBe("string");
    expect(access.canEdit).toBe(true);
    expect(access.pages).toEqual([
      { id: fam.childPageId, text: "Synthetic first words", editable: true },
      { id: fam.parentPageId, text: "", editable: true },
    ]);
  });

  it("allowed: the contributing child signed in under the parent's session in kid mode", async () => {
    const fam = await familyWithBook();
    await startKidMode(auth, db, h(fam.cookie));
    expect(await signInChild(auth, db, h(fam.cookie), fam.childId, "2468")).toBe("signed_in");
    const { ticket, access } = await openBookRoom(auth, db, h(fam.cookie), fam.bookId);
    expect(ticket.actor).toEqual({ kind: "child", childProfileId: fam.childId, familyId: fam.familyId, parentUserId: fam.parentUserId });
    expect(access.canEdit).toBe(true);
  });

  it("allowed per page: a child who only draws this book may change no page's words in the room (SS-87)", async () => {
    const fam = await familyWithBook();
    await db.update(contributor).set({ role: "illustrator" }).where(and(eq(contributor.bookId, fam.bookId), eq(contributor.childProfileId, fam.childId)));
    await startKidMode(auth, db, h(fam.cookie));
    expect(await signInChild(auth, db, h(fam.cookie), fam.childId, "2468")).toBe("signed_in");
    const { access } = await openBookRoom(auth, db, h(fam.cookie), fam.bookId);
    expect(access.pages.map((p) => p.editable)).toEqual([false, false]);
  });

  it("allowed to watch, not to edit: a sibling who isn't a contributor", async () => {
    const fam = await familyWithBook();
    const sibling = await createChildProfile({ db, actor: parent(fam.parentUserId, fam.familyId, true) }, fam.familyId, {
      nickname: "Kid Sib",
      ageBand: "9-12",
      avatar: "avatar-owl",
      pin: "1357",
      aiLevel: "off",
    });
    await startKidMode(auth, db, h(fam.cookie));
    expect(await signInChild(auth, db, h(fam.cookie), sibling.id, "1357")).toBe("signed_in");
    const before = (await denials(fam.familyId)).length;
    const { ticket, access } = await openBookRoom(auth, db, h(fam.cookie), fam.bookId);
    expect(access.canEdit).toBe(false);
    expect(access.pages.map((p) => p.editable)).toEqual([false, false]);
    // Watching is allowed, so neither the upgrade nor the minute re-check writes a denial row.
    expect((await checkBookRoomAccess(db, ticket, fam.bookId)).canEdit).toBe(false);
    expect(await denials(fam.familyId)).toHaveLength(before);
  });

  it("allowed per page: an invited co-author may edit the book but not the child's page", async () => {
    const fam = await familyWithBook();
    const coAuthor = await familyWithBook();
    await grant(db, fam.familyId, ["co_authors"], fam.parentUserId);
    await db.insert(contributor).values({ id: crypto.randomUUID(), bookId: fam.bookId, parentUserId: coAuthor.parentUserId, role: "writer", invitedByParentUserId: fam.parentUserId });
    const { access } = await openBookRoom(auth, db, h(coAuthor.cookie), fam.bookId);
    expect(access.canEdit).toBe(true);
    expect(access.pages).toEqual([
      { id: fam.childPageId, text: "Synthetic first words", editable: false },
      { id: fam.parentPageId, text: "", editable: true },
    ]);
  });

  it("denied: no session, a forged cookie, or kid mode with no child signed in", async () => {
    const fam = await familyWithBook();
    await expect(openBookRoom(auth, db, new Headers(), fam.bookId)).rejects.toMatchObject({ reason: "not_found" });
    await expect(openBookRoom(auth, db, h("storybook-local.session_token=forged.value"), fam.bookId)).rejects.toBeInstanceOf(AccessDeniedError);
    await startKidMode(auth, db, h(fam.cookie));
    await expect(openBookRoom(auth, db, h(fam.cookie), fam.bookId)).rejects.toMatchObject({ reason: "not_found" });
  });

  it("denied: without VPC, and while the family is on legal hold (audited, IDs only)", async () => {
    const fam = await familyWithBook();
    await revoke(db, fam.familyId, "vpc", fam.parentUserId);
    await expect(openBookRoom(auth, db, h(fam.cookie), fam.bookId)).rejects.toMatchObject({ reason: "consent_required" });
    await grant(db, fam.familyId, ["vpc"], fam.parentUserId);
    await db.update(family).set({ legalHold: true }).where(eq(family.id, fam.familyId));
    await expect(openBookRoom(auth, db, h(fam.cookie), fam.bookId)).rejects.toMatchObject({ reason: "legal_hold" });
    const rows = await denials(fam.familyId);
    expect(rows.map((r) => (r.metadata as { attemptedAction: string }).attemptedAction)).toEqual(["bookRoom.join", "bookRoom.join"]);
    expectNoText(rows, ["Synthetic first words"]);
  });

  it("denied: a missing book looks the same as another family's", async () => {
    const fam = await familyWithBook();
    await expect(openBookRoom(auth, db, h(fam.cookie), crypto.randomUUID())).rejects.toMatchObject({ reason: "not_found" });
    await expect(openBookRoom(auth, db, h(fam.cookie), "")).rejects.toThrow();
  });

  it("cross-family: another family's parent and child are refused", async () => {
    const famA = await familyWithBook();
    const famB = await familyWithBook();
    await expect(openBookRoom(auth, db, h(famB.cookie), famA.bookId)).rejects.toMatchObject({ reason: "outside_family" });
    await startKidMode(auth, db, h(famB.cookie));
    await signInChild(auth, db, h(famB.cookie), famB.childId, "2468");
    await expect(openBookRoom(auth, db, h(famB.cookie), famA.bookId)).rejects.toMatchObject({ reason: "outside_family" });
  });
});

describe("checkBookRoomAccess", () => {
  async function opened() {
    const fam = await familyWithBook();
    const { ticket } = await openBookRoom(auth, db, h(fam.cookie), fam.bookId);
    return { fam, ticket };
  }

  it("allowed: a ticket whose session is still there", async () => {
    const { fam, ticket } = await opened();
    expect((await checkBookRoomAccess(db, ticket, fam.bookId)).canEdit).toBe(true);
  });

  it("denied: the session ended (signed out) or the ticket names someone else", async () => {
    const { fam, ticket } = await opened();
    const forged: BookRoomTicket = { ...ticket, actor: { ...ticket.actor, parentUserId: "someone-else" } as BookRoomTicket["actor"] };
    await expect(checkBookRoomAccess(db, forged, fam.bookId)).rejects.toBeInstanceOf(BookRoomSessionEndedError);
    await expect(checkBookRoomAccess(db, { ...ticket, sessionId: crypto.randomUUID() }, fam.bookId)).rejects.toBeInstanceOf(BookRoomSessionEndedError);
    expect((await auth.handler(post("/sign-out", {}, fam.cookie))).status).toBe(200);
    await expect(checkBookRoomAccess(db, ticket, fam.bookId)).rejects.toBeInstanceOf(BookRoomSessionEndedError);
  });

  it("denied: the device switched to kid mode after the parent opened the room", async () => {
    const { fam, ticket } = await opened();
    await startKidMode(auth, db, h(fam.cookie));
    await expect(checkBookRoomAccess(db, ticket, fam.bookId)).rejects.toBeInstanceOf(BookRoomSessionEndedError);
  });

  it("denied: consent withdrawn, a legal hold, or the book deleted, while connected", async () => {
    const { fam, ticket } = await opened();
    await revoke(db, fam.familyId, "vpc", fam.parentUserId);
    await expect(checkBookRoomAccess(db, ticket, fam.bookId)).rejects.toMatchObject({ reason: "consent_required" });
    await grant(db, fam.familyId, ["vpc"], fam.parentUserId);
    await db.update(family).set({ legalHold: true }).where(eq(family.id, fam.familyId));
    await expect(checkBookRoomAccess(db, ticket, fam.bookId)).rejects.toMatchObject({ reason: "legal_hold" });
    await db.update(family).set({ legalHold: false }).where(eq(family.id, fam.familyId));
    await db.delete(book).where(eq(book.id, fam.bookId));
    await expect(checkBookRoomAccess(db, ticket, fam.bookId)).rejects.toMatchObject({ reason: "not_found" });
  });

  it("denied: the child is deleted while signed in to the room", async () => {
    const fam = await familyWithBook();
    await startKidMode(auth, db, h(fam.cookie));
    await signInChild(auth, db, h(fam.cookie), fam.childId, "2468");
    const { ticket } = await openBookRoom(auth, db, h(fam.cookie), fam.bookId);
    await deleteChildProfile({ db, actor: parent(fam.parentUserId, fam.familyId, true) }, { bucket }, fam.childId);
    await expect(checkBookRoomAccess(db, ticket, fam.bookId)).rejects.toBeInstanceOf(Error);
  });

  it("cross-family: a valid ticket for one book never opens another family's", async () => {
    const { ticket } = await opened();
    const other = await familyWithBook();
    await expect(checkBookRoomAccess(db, ticket, other.bookId)).rejects.toMatchObject({ reason: "outside_family" });
  });
});

describe("writeBackPageText", () => {
  it("allowed: writes the page's words to D1 as the ticket's person, through the story-text filter", async () => {
    const fam = await familyWithBook();
    const { ticket } = await openBookRoom(auth, db, h(fam.cookie), fam.bookId);
    const saved = await writeBackPageText(db, ticket, fam.bookId, fam.parentPageId, "Synthetic words from the room");
    expect(saved.text).toBe("Synthetic words from the room");
    const [row] = await db.select({ text: page.text }).from(page).where(eq(page.id, fam.parentPageId));
    expect(row?.text).toBe("Synthetic words from the room");
  });

  it("denied: a page of another book of the same family, or a ticket whose session ended", async () => {
    const fam = await familyWithBook();
    const { ticket } = await openBookRoom(auth, db, h(fam.cookie), fam.bookId);
    const other = crypto.randomUUID();
    await db.insert(book).values({ id: other, familyId: fam.familyId, title: "Synthetic Other", mode: "parent" });
    const otherPage = crypto.randomUUID();
    await db.insert(page).values({ id: otherPage, bookId: other, position: 0, text: "Synthetic other" });
    await expect(writeBackPageText(db, ticket, fam.bookId, otherPage, "x")).rejects.toMatchObject({ reason: "not_found" });
    await auth.handler(post("/sign-out", {}, fam.cookie));
    await expect(writeBackPageText(db, ticket, fam.bookId, fam.parentPageId, "x")).rejects.toBeInstanceOf(BookRoomSessionEndedError);
    const [row] = await db.select({ text: page.text }).from(page).where(eq(page.id, otherPage));
    expect(row?.text).toBe("Synthetic other");
  });

  it("denied: a family on legal hold, or after consent is withdrawn: the words in D1 don't change", async () => {
    const fam = await familyWithBook();
    const { ticket } = await openBookRoom(auth, db, h(fam.cookie), fam.bookId);
    await db.update(family).set({ legalHold: true }).where(eq(family.id, fam.familyId));
    await expect(writeBackPageText(db, ticket, fam.bookId, fam.parentPageId, "Synthetic held words")).rejects.toMatchObject({ reason: "legal_hold" });
    await db.update(family).set({ legalHold: false }).where(eq(family.id, fam.familyId));
    await revoke(db, fam.familyId, "vpc", fam.parentUserId);
    await expect(writeBackPageText(db, ticket, fam.bookId, fam.parentPageId, "Synthetic withdrawn words")).rejects.toMatchObject({ reason: "consent_required" });
    const [row] = await db.select({ text: page.text }).from(page).where(eq(page.id, fam.parentPageId));
    expect(row?.text).toBe("");
  });

  it("cross-family: another family's ticket can't write into this book", async () => {
    const famA = await familyWithBook();
    const famB = await familyWithBook();
    const { ticket } = await openBookRoom(auth, db, h(famB.cookie), famB.bookId);
    await expect(writeBackPageText(db, ticket, famA.bookId, famA.parentPageId, "x")).rejects.toMatchObject({ reason: "outside_family" });
  });
});

describe("the room deletion outbox and purgeDeletedBookRooms", () => {
  const retention = { kind: "system", job: "retention" } as const;

  function fakePurger() {
    const calls: string[] = [];
    const purger: BookRoomPurger = {
      wipe: async (bookId) => {
        calls.push(`wipe:${bookId}`);
      },
      removePages: async (bookId, pageIds) => {
        calls.push(`pages:${bookId}:${[...pageIds].sort().join(",")}`);
      },
    };
    return { purger, calls };
  }

  async function queued(bookId: string) {
    return db.select({ pageId: bookRoomDeletion.pageId, familyId: bookRoomDeletion.familyId }).from(bookRoomDeletion).where(eq(bookRoomDeletion.bookId, bookId));
  }

  it("every deleted book and page is queued by the trigger, whatever deleted it (a child's deletion included)", async () => {
    const fam = await familyWithBook();
    // Deleting the child deletes the child's page from the shared book.
    await deleteChildProfile({ db, actor: parent(fam.parentUserId, fam.familyId, true) }, { bucket }, fam.childId);
    expect(await queued(fam.bookId)).toEqual([{ pageId: fam.childPageId, familyId: fam.familyId }]);
    await db.delete(book).where(eq(book.id, fam.bookId));
    // The book's row, and nothing for the page the cascade took with it.
    expect(await queued(fam.bookId)).toEqual(
      expect.arrayContaining([
        { pageId: fam.childPageId, familyId: fam.familyId },
        { pageId: null, familyId: fam.familyId },
      ]),
    );
    expect(await queued(fam.bookId)).toHaveLength(2);
  });

  it("allowed: the retention job wipes deleted books' rooms and trims deleted pages, then empties the outbox", async () => {
    await db.delete(bookRoomDeletion);
    const gone = await familyWithBook();
    const trimmed = await familyWithBook();
    await db.delete(book).where(eq(book.id, gone.bookId));
    await db.delete(page).where(eq(page.id, trimmed.childPageId));
    const { purger, calls } = fakePurger();
    const result = await purgeDeletedBookRooms({ db, actor: retention }, purger);
    expect(result).toEqual({ wiped: 1, trimmed: 1, held: 0 });
    expect(calls.sort()).toEqual([`pages:${trimmed.bookId}:${trimmed.childPageId}`, `wipe:${gone.bookId}`].sort());
    expect(await db.select().from(bookRoomDeletion)).toEqual([]);
  });

  it("a family on legal hold keeps its rooms: their rows wait", async () => {
    await db.delete(bookRoomDeletion);
    const fam = await familyWithBook();
    await db.delete(book).where(eq(book.id, fam.bookId));
    await db.update(family).set({ legalHold: true }).where(eq(family.id, fam.familyId));
    const { purger, calls } = fakePurger();
    expect(await purgeDeletedBookRooms({ db, actor: retention }, purger)).toEqual({ wiped: 0, trimmed: 0, held: 1 });
    expect(calls).toEqual([]);
    expect(await queued(fam.bookId)).toHaveLength(1);
  });

  it("a room failure fails the run and keeps the rows, so the sweep retries and alerts", async () => {
    await db.delete(bookRoomDeletion);
    const fam = await familyWithBook();
    await db.delete(book).where(eq(book.id, fam.bookId));
    const broken: BookRoomPurger = { wipe: async () => Promise.reject(new Error("room unavailable")), removePages: async () => undefined };
    await expect(purgeDeletedBookRooms({ db, actor: retention }, broken)).rejects.toThrow();
    expect(await queued(fam.bookId)).toHaveLength(1);
  });

  it("denied: parents, staff and the backup job (cross-family included)", async () => {
    const fam = await familyWithBook();
    const { purger, calls } = fakePurger();
    await expect(purgeDeletedBookRooms({ db, actor: parent(fam.parentUserId, fam.familyId, true) }, purger)).rejects.toMatchObject({ reason: "system_only" });
    await expect(purgeDeletedBookRooms({ db, actor: { kind: "admin", staffId: "staff-synthetic" } }, purger)).rejects.toMatchObject({ reason: "system_only" });
    await expect(purgeDeletedBookRooms({ db, actor: { kind: "system", job: "backup" } }, purger)).rejects.toMatchObject({ reason: "system_not_allowed" });
    expect(calls).toEqual([]);
  });
});
