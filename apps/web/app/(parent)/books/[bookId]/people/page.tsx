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
import { bookName } from "@/lib/books/name";
import { currentParent } from "@/lib/auth";
import { getBindings } from "@/lib/bindings";
import { BookKindPicker } from "@/components/people/BookKindPicker";
import { MakersHero } from "@/components/people/MakersHero";
import { PageCredit } from "@/components/people/PageCredit";
import type { Maker } from "@/components/people/PersonAvatar";
import { PersonCard } from "@/components/people/PersonCard";
import { FlashToast } from "@/components/toast/FlashToast";
import { Notice } from "@/components/ui/Notice";
import { BackLink } from "@/components/ui/BackLink";

export const metadata: Metadata = { title: "Who’s making this book" };

// Per request: it depends on the session.
export const dynamic = "force-dynamic";

// Who works on a book (SS-87). The (parent) layout lets only a verified
// parent in; the book, its contributors and the family's children are read
// through the policy layer as that parent. Someone else's book is "not
// found". Invited co-authors from outside the family are listed but changed
// only through invitations (a later ticket).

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

  const keyOf = (person: PersonRef) => (person.kind === "parent" ? `parent:${person.parentUserId}` : `child:${person.childProfileId}`);
  const family: readonly Maker[] = [
    { key: `parent:${parent.parentUserId}`, kind: "parent", id: parent.parentUserId, name: "You" },
    ...children.map((c) => ({ key: `child:${c.id}`, kind: "child" as const, id: c.id, name: c.nickname, avatar: c.avatar })),
  ];
  const makerOf = (person: PersonRef): Maker =>
    family.find((m) => m.key === keyOf(person)) ?? {
      key: keyOf(person),
      kind: "parent",
      id: person.kind === "parent" ? person.parentUserId : person.childProfileId,
      name: "An invited grown-up",
    };
  const rolesFor = (maker: Maker) => people.find((p) => keyOf(p.person) === maker.key)?.roles ?? [];
  const guests = people.filter((p) => !p.inFamily);
  // Who can be given each part (SS-87 roles): the part's own role, or editor.
  const canTake = { writer: ["writer", "editor"], illustrator: ["illustrator", "editor"] } as const;
  const takers = (part: keyof typeof canTake) => people.filter((p) => p.roles.some((r) => (canTake[part] as readonly string[]).includes(r))).map((p) => makerOf(p.person));
  const message = result && result in results ? results[result as keyof typeof results] : null;

  return (
    <main className="mx-auto flex max-w-5xl flex-col gap-8 px-4 py-8 text-ink sm:px-8">
      <BackLink href="/family">Back to your bookshelf</BackLink>
      <MakersHero bookId={bookId} name={name} makers={family.filter((m) => rolesFor(m).length > 0)} />
      {message && (result === "saved" || result === "failed") ? (
        <FlashToast topic="result" tone={result === "saved" ? "success" : "error"} message={message} />
      ) : message ? (
        <Notice role="status" strong>
          {message}
        </Notice>
      ) : null}

      <BookKindPicker bookId={bookId} mode={book.mode} />

      <section aria-labelledby="people-h" className="flex flex-col gap-4">
        <div className="flex flex-col gap-1">
          <h2 id="people-h" className="text-[28px] leading-tight font-semibold">
            Your family on this book
          </h2>
          <p className="leading-relaxed text-ink-muted">Pick what each person does. Someone with nothing ticked can read the book but not change it.</p>
        </div>
        <ul className="grid gap-5 md:grid-cols-2">
          {family.map((maker, index) => (
            <PersonCard key={maker.key} bookId={bookId} maker={maker} current={rolesFor(maker)} index={index} />
          ))}
        </ul>
        {guests.length > 0 ? (
          <p className="text-sm text-ink-muted">
            {guests.length === 1 ? "One invited grown-up is" : `${guests.length} invited grown-ups are`} also on this book. Invitations are changed from the invitation, not here.
          </p>
        ) : null}
      </section>

      {credits.length > 0 ? (
        <section aria-labelledby="credits-h" className="flex flex-col gap-4">
          <div className="flex flex-col gap-1">
            <h2 id="credits-h" className="text-[28px] leading-tight font-semibold">
              Who made each page
            </h2>
            <p className="leading-relaxed text-ink-muted">
              A page is credited to whoever writes its first words and draws its first picture. To change that, give the page to someone else here.
            </p>
          </div>
          <ol className="grid items-start gap-4 md:grid-cols-2">
            {credits.map((c) => (
              <PageCredit
                key={c.pageId}
                bookId={bookId}
                page={c}
                credited={{ writer: c.writer && makerOf(c.writer), illustrator: c.illustrator && makerOf(c.illustrator) }}
                takers={{ writer: takers("writer"), illustrator: takers("illustrator") }}
              />
            ))}
          </ol>
        </section>
      ) : null}
    </main>
  );
}
