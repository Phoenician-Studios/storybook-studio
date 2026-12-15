import { AccessDeniedError, getBook, listBookContributors, listChildProfiles, type BookContributorView } from "@storybook-studio/db/access";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { setBookModeAction, setContributorRolesAction } from "@/lib/books/contributorActions";
import { currentParent } from "@/lib/auth";
import { getBindings } from "@/lib/bindings";

export const metadata: Metadata = { title: "Who’s making this book" };

// Per request: it depends on the session.
export const dynamic = "force-dynamic";

// Who works on a book (SS-87). The (parent) layout lets only a verified
// parent in; the book, its contributors and the family's children are read
// through the policy layer as that parent. Someone else's book is "not
// found". Invited co-authors from outside the family are listed but changed
// only through invitations (a later ticket).

const roleNames = { writer: "Writes the words", illustrator: "Draws the pictures", editor: "Edits words and pictures" } as const;
const modeNames = { kid: "My child’s book", parent: "My book for my child", co: "A family book, made together" } as const;
const results = {
  saved: "Saved.",
  failed: "That didn’t save. Please try again.",
  credited: "They’re credited on a page in that role. Their pages stay theirs until you give those pages to someone else.",
} as const;

export default async function BookPeoplePage({
  params,
  searchParams,
}: {
  params: Promise<{ bookId: string }>;
  searchParams: Promise<{ result?: string }>;
}) {
  const parent = await currentParent();
  if (!parent) redirect("/sign-in");
  const { bookId } = await params;
  const { result } = await searchParams;
  const { db } = await getBindings();
  const ctx = { db, actor: parent };
  let book: Awaited<ReturnType<typeof getBook>>;
  let people: BookContributorView[];
  try {
    [book, people] = await Promise.all([getBook(ctx, bookId), listBookContributors(ctx, bookId)]);
  } catch (error) {
    if (error instanceof AccessDeniedError) notFound();
    throw error;
  }
  const children = await listChildProfiles(ctx, parent.familyId);

  const rolesFor = (kind: "parent" | "child", id: string) =>
    people.find((p) => (p.person.kind === "parent" ? kind === "parent" && p.person.parentUserId === id : kind === "child" && p.person.childProfileId === id))?.roles ?? [];
  const family = [
    { kind: "parent" as const, id: parent.parentUserId, name: "You" },
    ...children.map((c) => ({ kind: "child" as const, id: c.id, name: c.nickname })),
  ];
  const guests = people.filter((p) => !p.inFamily);
  const message = result && result in results ? results[result as keyof typeof results] : null;

  return (
    <main className="mx-auto flex max-w-2xl flex-col gap-5 p-8 text-ink">
      <Link href="/family" className="self-start font-bold text-teal">
        Back to family
      </Link>
      <h1 className="text-2xl font-semibold">Who’s making “{book.title || "Untitled story"}”</h1>
      {message ? (
        <p role="status" className="rounded-2xl border border-line bg-white p-4 font-bold">
          {message}
        </p>
      ) : null}

      <section aria-labelledby="mode-h" className="flex flex-col gap-3 rounded-2xl border border-line bg-white p-5">
        <h2 id="mode-h" className="text-lg font-semibold">
          What kind of book is it?
        </h2>
        <form action={setBookModeAction} className="flex flex-col gap-2">
          <input type="hidden" name="bookId" value={bookId} />
          {(Object.keys(modeNames) as (keyof typeof modeNames)[]).map((mode) => (
            <label key={mode} className="flex min-h-12 items-center gap-3">
              <input type="radio" name="mode" value={mode} defaultChecked={book.mode === mode} className="h-5 w-5" />
              {modeNames[mode]}
            </label>
          ))}
          <button type="submit" className="min-h-12 self-start rounded-xl bg-ink px-5 font-bold text-white">
            Save the kind of book
          </button>
        </form>
      </section>

      <section aria-labelledby="people-h" className="flex flex-col gap-3">
        <h2 id="people-h" className="text-lg font-semibold">
          Your family on this book
        </h2>
        <p className="text-sm text-ink-muted">Pick what each person does. Someone with no boxes ticked can read the book but not change it.</p>
        {family.map((member) => {
          const current = rolesFor(member.kind, member.id);
          return (
            <form
              key={`${member.kind}-${member.id}`}
              action={setContributorRolesAction}
              aria-label={member.name}
              className="flex flex-col gap-2 rounded-2xl border border-line bg-white p-5"
            >
              <input type="hidden" name="bookId" value={bookId} />
              <input type="hidden" name="personKind" value={member.kind} />
              <input type="hidden" name="personId" value={member.id} />
              <fieldset className="flex flex-col gap-2">
                <legend className="mb-1 font-bold">{member.name}</legend>
                {(Object.keys(roleNames) as (keyof typeof roleNames)[]).map((role) => (
                  <label key={role} className="flex min-h-12 items-center gap-3">
                    <input type="checkbox" name="role" value={role} defaultChecked={current.includes(role)} className="h-5 w-5" />
                    {roleNames[role]}
                  </label>
                ))}
              </fieldset>
              <button type="submit" className="min-h-12 self-start rounded-xl border-2 border-line px-5 font-bold">
                Save for {member.name}
              </button>
            </form>
          );
        })}
        {guests.length > 0 ? (
          <p className="text-sm text-ink-muted">
            {guests.length === 1 ? "One invited grown-up is" : `${guests.length} invited grown-ups are`} also on this book. Invitations are changed from the invitation, not here.
          </p>
        ) : null}
      </section>
    </main>
  );
}
