import { decide, type BookRoomResource, type ChildActor, type ParentActor, type PersonRef } from "@storybook-studio/policy";
import { asc, eq } from "drizzle-orm";
import { contributor, family, page } from "../../schema";
import { resolveSessionById, resolveSession, type VerifiedSession } from "../auth/session";
import type { ParentAuth } from "../auth/parentAuth";
import { authorize } from "../authorize";
import type { AccessContext } from "../context";
import type { Database } from "../db";
import { AccessDeniedError, InvalidInputError } from "../errors";
import { loadBookResource } from "../loaders";
import { updatePageText, type SavedPageView } from "../pages";

// The live editing room of a book (SS-121): the Durable Object in
// workers/book-room holding the book's Yjs document. The room never queries
// D1 itself. It calls these functions, which find the session, load what the
// policy needs and authorize first, like every other data-access function.
//
// The web app's Worker checks the session cookie when the WebSocket opens
// (`openBookRoom`) and hands the room a ticket: the session's ID and the actor
// it resolved to. The room then re-checks the ticket (`checkBookRoomAccess`)
// when it accepts the socket and every minute while it stays open, so a
// signed-out session, a deleted book or child, a consent withdrawal or a legal
// hold closes the socket within a minute. The ticket is never sent to the
// client.

/** Who is in the room, as the room keeps it with the socket. IDs only. */
export interface BookRoomTicket {
  /** The parent's `auth_session.id` the socket was opened under. Never sent to the client. */
  readonly sessionId: string;
  readonly actor: ParentActor | ChildActor;
}

/** A page of the book as the room seeds its document from it. */
export interface BookRoomPage {
  readonly id: string;
  readonly text: string;
  /**
   * Whether this person may change this page (`page.update`): a co-author
   * may not change a page credited to a child (product plan §4). The room
   * refuses any change to a page that isn't editable for the sender.
   */
  readonly editable: boolean;
}

/** What the actor may do in the room now, and the book's pages (for seeding and the allowed page list). */
export interface BookRoomAccess {
  readonly canEdit: boolean;
  readonly pages: readonly BookRoomPage[];
}

/**
 * The session ended (signed out, expired, the parent or family deleted) or
 * changed (kid mode turned on or off, another child signed in). The room
 * closes the socket; the client opens a new one, which is checked afresh.
 */
export class BookRoomSessionEndedError extends Error {
  override readonly name = "BookRoomSessionEndedError";
  constructor() {
    super("Session ended");
  }
}

/** The actor a verified session acts as: the child in kid mode, else the parent. Null in kid mode with no child. */
function actorOf(session: VerifiedSession): ParentActor | ChildActor | null {
  if (!session.kidMode) return session.parent;
  const { childProfileId } = session.kidMode;
  if (childProfileId === null) return null;
  return { kind: "child", childProfileId, familyId: session.parent.familyId, parentUserId: session.parent.parentUserId };
}

function sameActor(a: ParentActor | ChildActor, b: ParentActor | ChildActor): boolean {
  if (a.kind === "parent" && b.kind === "parent") return a.parentUserId === b.parentUserId && a.familyId === b.familyId;
  if (a.kind === "child" && b.kind === "child") {
    return a.childProfileId === b.childProfileId && a.familyId === b.familyId && a.parentUserId === b.parentUserId;
  }
  return false;
}

async function loadRoomResource(db: Database, bookId: string): Promise<BookRoomResource | null> {
  const book = await loadBookResource(db, bookId);
  if (book === null) return null;
  const [row] = await db.select({ held: family.legalHold }).from(family).where(eq(family.id, book.family.familyId));
  return { type: "bookRoom", book, familyOnLegalHold: row?.held !== false };
}

/** Authorize joining (throws on denial, audited), then whether the actor may also edit, and the pages. */
async function access(ctx: AccessContext, bookId: string): Promise<BookRoomAccess> {
  const room = await loadRoomResource(ctx.db, bookId);
  await authorize(ctx, "bookRoom.join", room, { type: "book", id: bookId });
  if (room === null) throw new Error("authorize() lets a missing book through");
  // Whether they may also edit is a question, not a refused request: asked
  // without an audit row, or a family member who may only watch would add
  // one at every connect and at each minute's re-check.
  const canEdit = decide(ctx.actor, "bookRoom.edit", room).allowed;
  const rows = await ctx.db
    .select({ id: page.id, text: page.text, writer: page.writerContributorId, illustrator: page.illustratorContributorId })
    .from(page)
    .where(eq(page.bookId, bookId))
    .orderBy(asc(page.position));
  const people = new Map<string, PersonRef>();
  for (const c of await ctx.db
    .select({ id: contributor.id, parentUserId: contributor.parentUserId, childProfileId: contributor.childProfileId })
    .from(contributor)
    .where(eq(contributor.bookId, bookId))) {
    if (c.parentUserId !== null) people.set(c.id, { kind: "parent", parentUserId: c.parentUserId });
    else if (c.childProfileId !== null) people.set(c.id, { kind: "child", childProfileId: c.childProfileId });
  }
  const pages = rows.map((row) => {
    const credits = [row.writer, row.illustrator].flatMap((id) => {
      const person = id === null ? undefined : people.get(id);
      return person === undefined ? [] : [person];
    });
    // The same decision updatePageText makes (`page.write`, SS-87: a child
    // changes the words only as the book's writer or editor), per page,
    // without an audit row for each page the person may only watch.
    const editable = canEdit && decide(ctx.actor, "page.write", { type: "page", book: room.book, pageId: row.id, credits }).allowed;
    return { id: row.id, text: row.text, editable };
  });
  return { canEdit, pages };
}

/**
 * Open a book's live editing room for the request's session (SS-121): the
 * parent, or the child signed in under the parent's session in kid mode.
 * Throws `AccessDeniedError` when there is no usable session (reason
 * `not_found`, not audited: there is no actor) or the policy denies
 * `bookRoom.join` (audited). Returns the ticket the room keeps with the socket
 * and what the actor may do.
 */
export async function openBookRoom(
  auth: ParentAuth,
  db: Database,
  headers: Headers,
  bookId: string,
): Promise<{ readonly ticket: BookRoomTicket; readonly access: BookRoomAccess }> {
  if (typeof bookId !== "string" || bookId.length === 0 || bookId.length > 64) throw new InvalidInputError("bookId");
  const session = await resolveSession(auth, db, headers);
  const actor = session === null ? null : actorOf(session);
  if (session === null || actor === null) throw new AccessDeniedError("not_found");
  const ticket: BookRoomTicket = { sessionId: session.sessionId, actor };
  return { ticket, access: await access({ db, actor }, bookId) };
}

/**
 * Re-check a ticket the room holds (SS-121): the session still exists, hasn't
 * expired and still acts as the same parent or child, and the policy still
 * allows `bookRoom.join` (VPC, the book and the child still there, the
 * co-author still invited, no legal hold). Throws `BookRoomSessionEndedError`
 * or `AccessDeniedError`; the room closes the socket on either.
 */
export async function checkBookRoomAccess(db: Database, ticket: BookRoomTicket, bookId: string): Promise<BookRoomAccess> {
  const actor = await currentActor(db, ticket);
  return access({ db, actor }, bookId);
}

async function currentActor(db: Database, ticket: BookRoomTicket): Promise<ParentActor | ChildActor> {
  const session = await resolveSessionById(db, ticket.sessionId);
  const actor = session === null ? null : actorOf(session);
  if (actor === null || !sameActor(actor, ticket.actor)) throw new BookRoomSessionEndedError();
  return actor;
}

/**
 * Write one page's words from the room's document back to D1 (SS-121), as
 * the person who last changed that page: `bookRoom.edit` on the room (so not
 * while the family is on legal hold), then `updatePageText` (`page.update`,
 * the story-text filter, the book's last-edited time). The page must be in
 * the room's book. The room calls it when it takes a snapshot, so D1 stays the
 * book the preview, print and release checks read.
 */
export async function writeBackPageText(
  db: Database,
  ticket: BookRoomTicket,
  bookId: string,
  pageId: string,
  text: string,
): Promise<SavedPageView> {
  const actor = await currentActor(db, ticket);
  const ctx: AccessContext = { db, actor };
  // The room's own rule first: `page.update` alone doesn't know about legal
  // holds, and a held book's words must not change, not even from changes
  // the room took before the hold (the page stays pending in the room).
  await authorize(ctx, "bookRoom.edit", await loadRoomResource(db, bookId), { type: "book", id: bookId });
  const [row] = await db.select({ bookId: page.bookId }).from(page).where(eq(page.id, pageId));
  if (row !== undefined && row.bookId !== bookId) {
    // A page of another book: deny it exactly like a missing one (audited).
    await authorize(ctx, "page.update", null, { type: "page", id: pageId });
  }
  return updatePageText(ctx, pageId, text);
}
