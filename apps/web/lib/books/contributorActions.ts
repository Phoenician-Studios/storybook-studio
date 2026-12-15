"use server";

import { AccessDeniedError, InvalidInputError, reassignPageCredit, setBookContributor, setBookMode } from "@storybook-studio/db/access";
import { redirect } from "next/navigation";
import { z } from "zod";
import { currentParent } from "@/lib/auth";
import { getBindings } from "@/lib/bindings";
import { errorName, serverLog } from "@/lib/log";

// Who works on a book (SS-87): the family's parent adds family members with
// roles and sets the book's mode. Parent area only: the actor is the verified
// parent session (null in kid mode), never the request; the data-access layer
// checks the policy (parent-only, own family, VPC to add a child). Each form
// posts and comes back to the page with a generic outcome.

const roles = ["writer", "illustrator", "editor"] as const;
const bookId = z.string().min(1).max(64);
const personInput = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("parent"), id: z.string().min(1).max(64) }),
  z.object({ kind: z.literal("child"), id: z.string().min(1).max(64) }),
]);

function back(id: string, outcome: "saved" | "failed" | "credited" | "no_role"): never {
  redirect(`/books/${encodeURIComponent(id)}/people?result=${outcome}`);
}

function refused(id: string, error: unknown): never {
  if (error instanceof InvalidInputError && error.field === "credited") back(id, "credited");
  if (error instanceof InvalidInputError && error.field === "person") back(id, "no_role");
  if (error instanceof AccessDeniedError || error instanceof InvalidInputError) {
    serverLog.log("warn", "book.contributor_refused", { error: errorName(error) });
    back(id, "failed");
  }
  throw error;
}

/** Set one family member's roles on the book; no roles takes them off it. */
export async function setContributorRolesAction(form: FormData): Promise<void> {
  const parsed = z
    .object({ bookId, person: personInput, roles: z.array(z.enum(roles)).max(3) })
    .safeParse({
      bookId: form.get("bookId"),
      person: { kind: form.get("personKind"), id: form.get("personId") },
      roles: form.getAll("role"),
    });
  const parent = await currentParent();
  if (!parent) redirect("/sign-in");
  if (!parsed.success) {
    const raw = form.get("bookId");
    if (typeof raw === "string" && bookId.safeParse(raw).success) back(raw, "failed");
    redirect("/family");
  }
  const { person } = parsed.data;
  const { db } = await getBindings();
  try {
    await setBookContributor(
      { db, actor: parent },
      parsed.data.bookId,
      person.kind === "parent" ? { kind: "parent", parentUserId: person.id } : { kind: "child", childProfileId: person.id },
      parsed.data.roles,
    );
  } catch (error) {
    refused(parsed.data.bookId, error);
  }
  back(parsed.data.bookId, "saved");
}

/** Set the book's mode: kid, parent or co-authored. */
export async function setBookModeAction(form: FormData): Promise<void> {
  const parsed = z.object({ bookId, mode: z.enum(["kid", "parent", "co"]) }).safeParse({ bookId: form.get("bookId"), mode: form.get("mode") });
  const parent = await currentParent();
  if (!parent) redirect("/sign-in");
  if (!parsed.success) redirect("/family");
  const { db } = await getBindings();
  try {
    await setBookMode({ db, actor: parent }, parsed.data.bookId, parsed.data.mode);
  } catch (error) {
    refused(parsed.data.bookId, error);
  }
  back(parsed.data.bookId, "saved");
}

/**
 * Give a page's words or picture to someone else (SS-88): the only way a
 * credit changes. The person is posted as "child:<id>" or "parent:<id>"; the
 * data-access layer checks they hold a role covering that part.
 */
export async function reassignPageCreditAction(form: FormData): Promise<void> {
  const parsed = z
    .object({
      bookId,
      pageId: z.string().min(1).max(64),
      part: z.enum(["writer", "illustrator"]),
      person: z.string().regex(/^(child|parent):[^:]{1,64}$/),
    })
    .safeParse({ bookId: form.get("bookId"), pageId: form.get("pageId"), part: form.get("part"), person: form.get("person") });
  const parent = await currentParent();
  if (!parent) redirect("/sign-in");
  if (!parsed.success) {
    const raw = form.get("bookId");
    if (typeof raw === "string" && bookId.safeParse(raw).success) back(raw, "failed");
    redirect("/family");
  }
  const [kind, id] = parsed.data.person.split(":") as ["child" | "parent", string];
  const { db } = await getBindings();
  try {
    await reassignPageCredit(
      { db, actor: parent },
      parsed.data.pageId,
      parsed.data.part,
      kind === "parent" ? { kind: "parent", parentUserId: id } : { kind: "child", childProfileId: id },
    );
  } catch (error) {
    refused(parsed.data.bookId, error);
  }
  back(parsed.data.bookId, "saved");
}
