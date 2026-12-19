import {
  AccessDeniedError,
  getBook,
  listBookContributors,
  listChildProfiles,
  listPageCredits,
  type BookContributorView,
  type PageCreditsView,
} from "@storybook-studio/db/access";
import type { PersonRef } from "@storybook-studio/policy";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { reassignPageCreditAction, setBookModeAction, setContributorRolesAction } from "@/lib/books/contributorActions";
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
  no_role: "Only someone who does that part of the book can be given it. Tick their box above first.",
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
  let credits: PageCreditsView[];
  try {
    [book, people, credits] = await Promise.all([getBook(ctx, bookId), listBookContributors(ctx, bookId), listPageCredits(ctx, bookId)]);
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
  const keyOf = (person: PersonRef) => (person.kind === "parent" ? `parent:${person.parentUserId}` : `child:${person.childProfileId}`);
  const nameOf = (person: PersonRef | null) => {
    if (person === null) return "No one yet";
    const member = family.find((m) => `${m.kind}:${m.id}` === keyOf(person));
    return member?.name ?? "An invited grown-up";
  };
  // Who can be given each part (SS-87 roles): the part's own role, or editor.
  const canTake = { writer: ["writer", "editor"], illustrator: ["illustrator", "editor"] } as const;
  const takers = (part: keyof typeof canTake) => people.filter((p) => p.roles.some((r) => (canTake[part] as readonly string[]).includes(r)));
  const partNames = { writer: "Words by", illustrator: "Pictures by" } as const;
  const message = result && result in results ? results[result as keyof typeof results] : null;

  return (
    <main className="mx-auto flex max-w-2xl flex-col gap-5 p-8 text-ink">
      <Link href="/family" className="self-start font-strong text-teal">
        Back to family
      </Link>
      <h1 className="text-2xl font-semibold">Who’s making “{book.title || "Untitled story"}”</h1>
      {message ? (
        <p role="status" className="rounded-card border border-line bg-white p-4 font-strong">
          {message}
        </p>
      ) : null}

      <section aria-labelledby="mode-h" className="flex flex-col gap-3 rounded-card border border-line bg-white p-5">
        <h2 id="mode-h" className="text-lg font-semibold">
          What kind of book is it?
        </h2>
        <form action={setBookModeAction} className="flex flex-col gap-2">
          <input type="hidden" name="bookId" value={bookId} />
          {(Object.keys(modeNames) as (keyof typeof modeNames)[]).map((mode) => (
            <label key={mode} className="flex min-h-control items-center gap-3">
              <input type="radio" name="mode" value={mode} defaultChecked={book.mode === mode} className="h-5 w-5" />
              {modeNames[mode]}
            </label>
          ))}
          <button type="submit" className="min-h-control self-start rounded-control bg-teal px-5 font-strong text-white">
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
              className="flex flex-col gap-2 rounded-card border border-line bg-white p-5"
            >
              <input type="hidden" name="bookId" value={bookId} />
              <input type="hidden" name="personKind" value={member.kind} />
              <input type="hidden" name="personId" value={member.id} />
              <fieldset className="flex flex-col gap-2">
                <legend className="mb-1 font-strong">{member.name}</legend>
                {(Object.keys(roleNames) as (keyof typeof roleNames)[]).map((role) => (
                  <label key={role} className="flex min-h-control items-center gap-3">
                    <input type="checkbox" name="role" value={role} defaultChecked={current.includes(role)} className="h-5 w-5" />
                    {roleNames[role]}
                  </label>
                ))}
              </fieldset>
              <button type="submit" className="min-h-control self-start rounded-control border-card border-line px-5 font-strong">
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

      {credits.length > 0 ? (
        <section aria-labelledby="credits-h" className="flex flex-col gap-3">
          <h2 id="credits-h" className="text-lg font-semibold">
            Who made each page
          </h2>
          <p className="text-sm text-ink-muted">
            A page is credited to whoever writes its first words and draws its first picture. To change that, give the page to someone else here.
          </p>
          <ol className="flex flex-col gap-3">
            {credits.map((c) => (
              <li key={c.pageId} className="flex flex-col gap-3 rounded-card border border-line bg-white p-5">
                <h3 className="font-strong">Page {c.position + 1}</h3>
                {(["writer", "illustrator"] as const).map((part) => {
                  const current = c[part];
                  const options = takers(part);
                  return (
                    <form key={part} action={reassignPageCreditAction} className="flex flex-wrap items-center gap-3">
                      <input type="hidden" name="bookId" value={bookId} />
                      <input type="hidden" name="pageId" value={c.pageId} />
                      <input type="hidden" name="part" value={part} />
                      <label className="flex flex-wrap items-center gap-2">
                        <span>
                          {partNames[part]} {nameOf(current)}. Give to
                        </span>
                        <select
                          name="person"
                          defaultValue={current ? keyOf(current) : ""}
                          aria-label={`${partNames[part]} on page ${c.position + 1}`}
                          className="min-h-control rounded-control border-card border-line px-3"
                        >
                          {current ? null : <option value="">Choose someone</option>}
                          {options.map((p) => (
                            <option key={keyOf(p.person)} value={keyOf(p.person)}>
                              {nameOf(p.person)}
                            </option>
                          ))}
                        </select>
                      </label>
                      <button type="submit" className="min-h-control rounded-control border-card border-line px-4 font-strong">
                        Save {part === "writer" ? "words" : "pictures"} on page {c.position + 1}
                      </button>
                    </form>
                  );
                })}
              </li>
            ))}
          </ol>
        </section>
      ) : null}
    </main>
  );
}
