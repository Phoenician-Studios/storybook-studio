import {
  AccessDeniedError,
  getBook,
  listBookContributors,
  listChildProfiles,
  listFamilyBooks,
  listPageCredits,
  type BookContributorView,
  type PageCreditsView,
} from "@storybook-studio/db/access";
import type { PersonRef } from "@storybook-studio/policy";
import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { reassignPageCreditAction, setBookModeAction, setContributorRolesAction } from "@/lib/books/contributorActions";
import { bookName } from "@/lib/books/name";
import { currentParent } from "@/lib/auth";
import { getBindings } from "@/lib/bindings";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { Notice } from "@/components/ui/Notice";
import { BackLink } from "@/components/ui/BackLink";
import { PageHero } from "@/components/parent/PageHero";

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
  const [children, shelf] = await Promise.all([listChildProfiles(ctx, parent.familyId), listFamilyBooks(ctx, parent.familyId)]);
  const name = bookName(shelf.find((b) => b.id === bookId) ?? book);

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
    <main className="mx-auto flex max-w-5xl flex-col gap-5 px-4 py-8 text-ink sm:px-8">
      <BackLink href="/family">Back to your bookshelf</BackLink>
      <PageHero scene="together" title={`Who’s making “${name}”`}>
        <p>
          The best books are often made together. One of you writes while the other draws, or you swap halfway. Choose who does what,
          and every page gives credit to the person who really made it.
        </p>
      </PageHero>
      {message ? (
        <Notice role="status" strong>
          {message}
        </Notice>
      ) : null}

      <Card aria-labelledby="mode-h" padding="md">
        <h2 id="mode-h" className="text-lg font-semibold">
          What kind of book is it?
        </h2>
        <form action={setBookModeAction} className="flex flex-col gap-2">
          <input type="hidden" name="bookId" value={bookId} />
          {(Object.keys(modeNames) as (keyof typeof modeNames)[]).map((mode) => (
            <label key={mode} className="flex min-h-control items-center gap-3">
              <input type="radio" name="mode" value={mode} defaultChecked={book.mode === mode} className="h-5 w-5 accent-teal" />
              {modeNames[mode]}
            </label>
          ))}
          <Button type="submit" className="self-start">
            Save the kind of book
          </Button>
        </form>
      </Card>

      <section aria-labelledby="people-h" className="flex flex-col gap-3">
        <h2 id="people-h" className="text-lg font-semibold">
          Your family on this book
        </h2>
        <p className="text-sm text-ink-muted">Pick what each person does. Someone with no boxes ticked can read the book but not change it.</p>
        <div className="grid items-start gap-3 md:grid-cols-2">
          {family.map((member) => {
            const current = rolesFor(member.kind, member.id);
            return (
              <Card as="div" key={`${member.kind}-${member.id}`} padding="md">
              <form action={setContributorRolesAction} aria-label={member.name} className="flex flex-col gap-2">
                <input type="hidden" name="bookId" value={bookId} />
                <input type="hidden" name="personKind" value={member.kind} />
                <input type="hidden" name="personId" value={member.id} />
                <fieldset className="flex flex-col gap-2">
                  <legend className="mb-1 font-strong">{member.name}</legend>
                  {(Object.keys(roleNames) as (keyof typeof roleNames)[]).map((role) => (
                    <label key={role} className="flex min-h-control items-center gap-3">
                      <input type="checkbox" name="role" value={role} defaultChecked={current.includes(role)} className="h-5 w-5 accent-teal" />
                      {roleNames[role]}
                    </label>
                  ))}
                </fieldset>
                <Button type="submit" variant="secondary" className="self-start">
                  Save for {member.name}
                </Button>
              </form>
              </Card>
            );
          })}
        </div>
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
              <Card as="li" key={c.pageId} padding="md">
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
                          className="min-h-control rounded-field border-card border-field bg-white px-3 text-ink focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-focus"
                        >
                          {current ? null : <option value="">Choose someone</option>}
                          {options.map((p) => (
                            <option key={keyOf(p.person)} value={keyOf(p.person)}>
                              {nameOf(p.person)}
                            </option>
                          ))}
                        </select>
                      </label>
                      <Button type="submit" variant="secondary">
                        Save {part === "writer" ? "words" : "pictures"} on page {c.position + 1}
                      </Button>
                    </form>
                  );
                })}
              </Card>
            ))}
          </ol>
        </section>
      ) : null}
    </main>
  );
}
