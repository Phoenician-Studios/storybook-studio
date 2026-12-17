import { can, decide, type Actor, type BookResource, type PersonRef } from "@storybook-studio/policy";
import { and, asc, desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { book, bookTurn, childProfile, contributor, page, parentUser, turnTasks } from "../schema";
import type { EmailSender } from "./auth/email";
import { authorize } from "./authorize";
import type { AccessContext } from "./context";
import { trackedSender } from "./emailContacts";
import { InvalidInputError } from "./errors";
import { loadBookResource, loadFamilyScope, loadPageResource } from "./loaders";

// "Your turn" (SS-89, product plan §4 "Async turns"): one person is up next
// on a book, optionally on a page and for the words or the picture. Passing
// the turn emails grown-ups only, never a child: the next grown-up, or, when
// a child is next, the family's parents. The emails carry no child content:
// no names, no book title. A child sees "your turn" only inside the app.

export type TurnTask = (typeof turnTasks)[number];

export interface TurnView {
  readonly bookId: string;
  readonly next: PersonRef;
  /** The page to work on (1-based), or null for anywhere in the book. */
  readonly pageNumber: number | null;
  readonly task: TurnTask;
  readonly passedAt: Date;
  /** The next person is the one asking. */
  readonly isMine: boolean;
}

export interface TurnOnBook extends TurnView {
  readonly title: string;
}

const passInput = z
  .object({
    next: z.discriminatedUnion("kind", [
      z.object({ kind: z.literal("child"), childProfileId: z.string().min(1).max(64) }).strict(),
      z.object({ kind: z.literal("parent"), parentUserId: z.string().min(1).max(64) }).strict(),
    ]),
    pageNumber: z.number().int().min(1).max(64).nullable(),
    task: z.enum(turnTasks),
  })
  .strict();

export type PassTurnInput = z.input<typeof passInput>;

/** What happened to the alert emails: how many went, and how many failed (never to whom). */
export interface TurnAlerts {
  readonly sent: number;
  readonly failed: number;
}

function personOfRow(row: { childProfileId: string | null; parentUserId: string | null }): PersonRef {
  return row.childProfileId !== null ? { kind: "child", childProfileId: row.childProfileId } : { kind: "parent", parentUserId: row.parentUserId ?? "" };
}

function isActor(ctx: AccessContext, person: PersonRef): boolean {
  const { actor } = ctx;
  if (person.kind === "child") return actor.kind === "child" && actor.childProfileId === person.childProfileId;
  return actor.kind === "parent" && actor.parentUserId === person.parentUserId;
}

function view(ctx: AccessContext, row: typeof bookTurn.$inferSelect): TurnView {
  const next = personOfRow(row);
  return {
    bookId: row.bookId,
    next,
    pageNumber: row.pagePosition === null ? null : row.pagePosition + 1,
    task: row.task,
    passedAt: row.passedAt,
    isMine: isActor(ctx, next),
  };
}

/** Fixed copy only (docs/email.md): no names, no titles, nothing a child made. */
const alertCopy = {
  grownUp: {
    subject: "It’s your turn on a book",
    text: "Someone passed you the turn on a book in Storybook Studio. Sign in to see what’s next.",
  },
  child: {
    subject: "A child in your family has a turn",
    text: "It’s a child’s turn on a book in your family. When they’re ready, open Storybook Studio with them.",
  },
} as const;

function html(text: string): string {
  return `<p>${text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")}</p>`;
}

/**
 * Pass the turn on a book (`book.passTurn`: anyone working on it). The next
 * person must be on the book: one of the family's parents, or someone with a
 * role on it (a contributing child, an invited co-author). The page, when
 * given, must exist. Replaces the book's turn, then emails grown-ups only
 * (the next grown-up, or the family's parents when a child is next; never
 * the person passing it). A failed email doesn't undo the turn.
 */
export async function passTurn(
  ctx: AccessContext,
  bookId: string,
  input: PassTurnInput,
  options: { readonly email?: EmailSender } = {},
): Promise<{ readonly turn: TurnView; readonly alerts: TurnAlerts }> {
  const resource = await loadBookResource(ctx.db, bookId);
  await authorize(ctx, "book.passTurn", resource, { type: "book", id: bookId });
  if (resource === null) throw new Error("authorize() lets a missing book through");
  const parsed = passInput.safeParse(input);
  if (!parsed.success) throw new InvalidInputError(String(parsed.error.issues[0]?.path[0] ?? "input"));
  const { next, pageNumber, task } = parsed.data;
  const familyId = resource.family.familyId;

  // The next person is on the book: someone with a role on it, or one of the family's parents.
  const roles = await ctx.db
    .select({ role: contributor.role })
    .from(contributor)
    .where(
      and(
        eq(contributor.bookId, bookId),
        next.kind === "child" ? eq(contributor.childProfileId, next.childProfileId) : eq(contributor.parentUserId, next.parentUserId),
      ),
    );
  const [familyParent] =
    next.kind === "parent"
      ? await ctx.db
          .select({ id: parentUser.id })
          .from(parentUser)
          .where(and(eq(parentUser.id, next.parentUserId), eq(parentUser.familyId, familyId)))
          .limit(1)
      : [];
  if (roles.length === 0 && familyParent === undefined) throw new InvalidInputError("next");
  let pageId: string | null = null;
  if (pageNumber !== null) {
    const [exists] = await ctx.db
      .select({ id: page.id })
      .from(page)
      .where(and(eq(page.bookId, bookId), eq(page.position, pageNumber - 1)));
    if (!exists) throw new InvalidInputError("pageNumber");
    pageId = exists.id;
  }
  // They can do what the turn asks (SS-87 roles): on that page, as the policy would decide for
  // them; with no page, by their roles. Else `task`, so nobody gets a turn they can't take.
  if (!(await canTake(ctx, { next, familyId, roles: roles.map((r) => r.role), pageId, task }, resource))) {
    throw new InvalidInputError("task");
  }

  const turn = {
    familyId,
    childProfileId: next.kind === "child" ? next.childProfileId : null,
    parentUserId: next.kind === "parent" ? next.parentUserId : null,
    pagePosition: pageNumber === null ? null : pageNumber - 1,
    task,
    passedAt: new Date(),
  };
  const [saved] = await ctx.db
    .insert(bookTurn)
    .values({ bookId, ...turn })
    .onConflictDoUpdate({ target: bookTurn.bookId, set: turn })
    .returning();
  if (!saved) throw new Error("the turn wasn't saved");

  const alerts = await sendAlerts(ctx, familyId, next, options.email);
  return { turn: view(ctx, saved), alerts };
}

const coverage = { write: ["writer", "editor"], draw: ["illustrator", "editor"] } as const;

async function canTake(
  ctx: AccessContext,
  t: {
    readonly next: PersonRef;
    readonly familyId: string;
    readonly roles: readonly string[];
    readonly pageId: string | null;
    readonly task: TurnTask;
  },
  book: BookResource,
): Promise<boolean> {
  const actor = await recipientActor(ctx, t.next, t.familyId);
  if (actor === null) return false;
  // They may work on the book at all, as the policy decides for them now (consent, co-author access).
  if (!can(actor, "book.passTurn", book)) return false;
  const parts = t.task === "any" ? (["write", "draw"] as const) : ([t.task] as const);
  if (t.pageId === null) {
    // Anywhere in the book: grown-ups aren't limited by role (SS-87: the family's parents and
    // invited co-authors, whose access the check above already decided); a child needs a role
    // that covers the part.
    if (t.next.kind === "parent") return true;
    return parts.some((part) => t.roles.some((role) => (coverage[part] as readonly string[]).includes(role)));
  }
  const resource = await loadPageResource(ctx.db, t.pageId);
  if (resource === null) return false;
  return parts.some((part) => can(actor, part === "write" ? "page.write" : "page.illustrate", resource));
}

/** The next person as a policy actor, to ask what they may do. */
async function recipientActor(ctx: AccessContext, next: PersonRef, familyId: string): Promise<Actor | null> {
  if (next.kind === "child") {
    // Who the child signs in under doesn't change what they may edit; any of the family's parents stands in.
    const [someParent] = await ctx.db.select({ id: parentUser.id }).from(parentUser).where(eq(parentUser.familyId, familyId)).limit(1);
    return { kind: "child", childProfileId: next.childProfileId, familyId, parentUserId: someParent?.id ?? "" };
  }
  const [grownUp] = await ctx.db.select({ familyId: parentUser.familyId }).from(parentUser).where(eq(parentUser.id, next.parentUserId));
  return grownUp ? { kind: "parent", parentUserId: next.parentUserId, familyId: grownUp.familyId, grownUpPinVerified: false } : null;
}

/**
 * A saved turn the next person can still take (SS-89): still on the book,
 * the page still there, and their roles (or the page's credits) still let
 * them do the part. Roles can change after the turn was passed; a turn that
 * no longer fits isn't shown.
 */
async function stillTakeable(ctx: AccessContext, row: typeof bookTurn.$inferSelect): Promise<boolean> {
  const next = personOfRow(row);
  const roles = await ctx.db
    .select({ role: contributor.role })
    .from(contributor)
    .where(
      and(
        eq(contributor.bookId, row.bookId),
        next.kind === "child" ? eq(contributor.childProfileId, next.childProfileId) : eq(contributor.parentUserId, next.parentUserId),
      ),
    );
  const [familyParent] =
    next.kind === "parent"
      ? await ctx.db
          .select({ id: parentUser.id })
          .from(parentUser)
          .where(and(eq(parentUser.id, next.parentUserId), eq(parentUser.familyId, row.familyId)))
          .limit(1)
      : [];
  if (roles.length === 0 && familyParent === undefined) return false;
  let pageId: string | null = null;
  if (row.pagePosition !== null) {
    const [onPage] = await ctx.db
      .select({ id: page.id })
      .from(page)
      .where(and(eq(page.bookId, row.bookId), eq(page.position, row.pagePosition)));
    if (!onPage) return false;
    pageId = onPage.id;
  }
  const book = await loadBookResource(ctx.db, row.bookId);
  if (book === null) return false;
  return canTake(ctx, { next, familyId: row.familyId, roles: roles.map((r) => r.role), pageId, task: row.task }, book);
}

async function sendAlerts(ctx: AccessContext, familyId: string, next: PersonRef, email: EmailSender | undefined): Promise<TurnAlerts> {
  if (email === undefined) return { sent: 0, failed: 0 };
  const actorParent = ctx.actor.kind === "parent" ? ctx.actor.parentUserId : null;
  const recipients =
    next.kind === "parent"
      ? next.parentUserId === actorParent
        ? []
        : await ctx.db.select({ email: parentUser.email }).from(parentUser).where(eq(parentUser.id, next.parentUserId))
      : (await ctx.db.select({ id: parentUser.id, email: parentUser.email }).from(parentUser).where(eq(parentUser.familyId, familyId))).filter(
          (p) => p.id !== actorParent,
        );
  const copy = next.kind === "parent" ? alertCopy.grownUp : alertCopy.child;
  const sender = trackedSender(ctx.db, email);
  let sent = 0;
  let failed = 0;
  for (const r of recipients) {
    try {
      await sender.send({ to: r.email, subject: copy.subject, text: copy.text, html: html(copy.text) });
      sent += 1;
    } catch {
      // Never the address or the provider's message; the caller logs counts only.
      failed += 1;
    }
  }
  return { sent, failed };
}

/** Whose turn it is on a book (`book.read`), or null when nobody's turn is set or the next person can no longer take it. */
export async function getTurn(ctx: AccessContext, bookId: string): Promise<TurnView | null> {
  const resource = await loadBookResource(ctx.db, bookId);
  await authorize(ctx, "book.read", resource, { type: "book", id: bookId });
  const [row] = await ctx.db.select().from(bookTurn).where(eq(bookTurn.bookId, bookId));
  return row && (await stillTakeable(ctx, row)) ? view(ctx, row) : null;
}

/**
 * The family's books with a turn set, newest first (`book.list` on the
 * family: its parents and children), for the family page and the child's
 * home. A child sees the books it may read; "isMine" marks their own turns.
 */
export async function listFamilyTurns(ctx: AccessContext, familyId: string): Promise<TurnOnBook[]> {
  const family = await loadFamilyScope(ctx.db, familyId);
  await authorize(ctx, "book.list", { type: "family", family }, { type: "family", id: familyId });
  const rows = await ctx.db
    .select({ turn: bookTurn, title: book.title })
    .from(bookTurn)
    .innerJoin(book, eq(book.id, bookTurn.bookId))
    .where(and(eq(bookTurn.familyId, familyId), eq(book.familyId, familyId)))
    .orderBy(desc(bookTurn.passedAt), sql`${bookTurn.bookId}`);
  const out: TurnOnBook[] = [];
  for (const r of rows) {
    // Each book still checked with the policy, as reading it would be.
    const resource = await loadBookResource(ctx.db, r.turn.bookId);
    if (resource === null || !decide(ctx.actor, "book.read", resource).allowed) continue;
    if (!(await stillTakeable(ctx, r.turn))) continue;
    out.push({ ...view(ctx, r.turn), title: r.title });
  }
  return out;
}

export interface TurnCandidate {
  readonly person: PersonRef;
  /** What their roles let them do anywhere in the book (SS-87): the family's parents do both. */
  readonly does: "write" | "draw" | "both";
  /** A child's nickname; a grown-up's first name (the first word of the account name), shown only inside the app. */
  readonly name: string;
  readonly isMe: boolean;
}

/**
 * Who the turn can go to on a book (`book.read`): everyone with a role on it
 * and the family's parents, once each. For the "Pass the turn" choices.
 */
export async function listTurnCandidates(ctx: AccessContext, bookId: string): Promise<TurnCandidate[]> {
  const resource = await loadBookResource(ctx.db, bookId);
  await authorize(ctx, "book.read", resource, { type: "book", id: bookId });
  if (resource === null) throw new Error("authorize() lets a missing book through");
  const familyId = resource.family.familyId;
  const [children, grownUps, familyParents] = await ctx.db.batch([
    ctx.db
      .select({ id: childProfile.id, nickname: childProfile.nickname, role: contributor.role })
      .from(contributor)
      .innerJoin(childProfile, eq(childProfile.id, contributor.childProfileId))
      .where(eq(contributor.bookId, bookId))
      .orderBy(asc(childProfile.nickname)),
    ctx.db
      .selectDistinct({ id: parentUser.id, name: parentUser.name })
      .from(contributor)
      .innerJoin(parentUser, eq(parentUser.id, contributor.parentUserId))
      .where(eq(contributor.bookId, bookId)),
    ctx.db.select({ id: parentUser.id, name: parentUser.name }).from(parentUser).where(eq(parentUser.familyId, familyId)),
  ]);
  const kids = new Map<string, { nickname: string; roles: string[] }>();
  for (const c of children) {
    const kid = kids.get(c.id) ?? { nickname: c.nickname, roles: [] };
    kid.roles.push(c.role);
    kids.set(c.id, kid);
  }
  const people: TurnCandidate[] = [...kids.entries()].map(([id, kid]) => {
    const person: PersonRef = { kind: "child", childProfileId: id };
    const writes = kid.roles.some((r) => (coverage.write as readonly string[]).includes(r));
    const draws = kid.roles.some((r) => (coverage.draw as readonly string[]).includes(r));
    return { person, name: kid.nickname, does: writes && draws ? "both" : writes ? "write" : "draw", isMe: isActor(ctx, person) };
  });
  const seen = new Set<string>();
  for (const g of [...familyParents, ...grownUps]) {
    if (seen.has(g.id)) continue;
    seen.add(g.id);
    const person: PersonRef = { kind: "parent", parentUserId: g.id };
    people.push({ person, name: firstName(g.name), does: "both", isMe: isActor(ctx, person) });
  }
  // Only people the policy lets work on the book now (a co-author whose consent was withdrawn drops out).
  const able: TurnCandidate[] = [];
  for (const c of people) {
    const actor = await recipientActor(ctx, c.person, familyId);
    if (actor !== null && can(actor, "book.passTurn", resource)) able.push(c);
  }
  return able;
}

function firstName(name: string): string {
  return name.trim().split(/\s+/)[0] || "A grown-up";
}
