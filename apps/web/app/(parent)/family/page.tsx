import { getConsentStatus, getGrownUpPinStatus, listChildProfiles, listFamilyBooks, listFamilyTurns, listRetentionNotices } from "@storybook-studio/db/access";
import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { ChildAvatar } from "@/components/children/ChildAvatar";
import { BookCard, turnOwner } from "@/components/parent/BookCard";
import { HowItWorks } from "@/components/parent/HowItWorks";
import { PageHero } from "@/components/parent/PageHero";
import { StorySparks } from "@/components/parent/StorySparks";
import { WaitingOnYou } from "@/components/parent/WaitingOnYou";
import { bookName } from "@/lib/books/name";
import { currentParent } from "@/lib/auth";
import { getBindings } from "@/lib/bindings";
import { ageBandLabels, aiLevelLabels } from "@/lib/children/labels";
import { startKidModeAction } from "@/lib/kids/actions";
import { startStoryAction } from "@/lib/planner/actions";
import { keepDraftAction } from "@/lib/retention/actions";
import { shareLinksOpenFor } from "@/lib/share/open";
import { Button, buttonClass } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { Notice } from "@/components/ui/Notice";
import { TextLink } from "@/components/ui/TextLink";

export const metadata: Metadata = { title: "Your family’s bookshelf" };

const plusIcon = (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" aria-hidden="true">
    <path d="M12 5v14M5 12h14" />
  </svg>
);

const emptyShelfArt = (
  <svg width="132" height="96" viewBox="0 0 132 96" aria-hidden="true">
    <rect x="14" y="20" width="22" height="64" rx="3" className="fill-cover-night" />
    <rect x="39" y="30" width="18" height="54" rx="3" className="fill-cover-rose" />
    <rect x="60" y="14" width="24" height="70" rx="3" className="fill-marigold" />
    <rect x="92" y="25" width="20" height="60" rx="3" className="fill-cover-lagoon" transform="rotate(12 102 84)" />
    <path d="M4 87h124" className="stroke-ink" strokeWidth="4" strokeLinecap="round" />
  </svg>
);

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const shelfSummary = (books: number, kids: number) => `${count(books, "book", "books")} · ${count(kids, "child", "children")}`;

// Per request: it depends on the session and the family's consent.
export const dynamic = "force-dynamic";

// The family bookshelf (SS-216, the Family bookshelf mockup board): what is
// waiting on the parent, the books, the children and kid mode. The (parent) layout
// lets only a signed-in, verified parent reach it (SS-60). Until the family
// has verifiable parental consent (SS-61), it points the parent to the notice
// and consent step; the server refuses child data either way.
export default async function FamilyPage({
  searchParams,
}: {
  readonly searchParams: Promise<{ consent?: string; locked?: string; draft?: string; bookDeleted?: string }>;
}) {
  const parent = await currentParent();
  if (!parent) redirect("/sign-in");
  const { db } = await getBindings();
  const ctx = { db, actor: parent };
  const [status, pin, notices, books, turns, children, canShare] = await Promise.all([
    getConsentStatus(ctx, parent.familyId),
    getGrownUpPinStatus(ctx, parent.familyId),
    // Retention warnings (SS-115): the channel that works today, until an email provider is set up.
    listRetentionNotices(ctx, parent.familyId),
    // The family's books (SS-87: who works on each); SS-216: the shelf.
    listFamilyBooks(ctx, parent.familyId),
    // Whose turn it is on each book (SS-89): the in-app side of the turn alerts.
    listFamilyTurns(ctx, parent.familyId),
    listChildProfiles(ctx, parent.familyId),
    shareLinksOpenFor(parent.familyId),
  ]);
  const bookOf = new Map(books.map((b) => [b.id, b]));
  const turnOf = new Map(turns.map((t) => [t.bookId, t]));
  const { consent, locked, draft, bookDeleted } = await searchParams;
  const dateLabel = (at: Date) => at.toLocaleDateString("en-US", { dateStyle: "long", timeZone: "UTC" });

  // Parent-authored books (SS-69): the parent board with its templates.
  const writeBook = (
    <form action={startStoryAction}>
      <Button type="submit">{plusIcon}Write a book for your child</Button>
    </form>
  );

  return (
    <main className="mx-auto flex max-w-6xl flex-col gap-6 px-4 py-8 text-ink sm:px-8">
      <PageHero scene="story" title="Your family’s bookshelf">
        {status.vpc ? (
          books.length > 0 ? (
            <>
              <p>
                Look what your family is making! Pick up a story where you left off, see what needs a grown-up, or start something
                brand new.
              </p>
              <p className="font-strong">{shelfSummary(books.length, children.length)}</p>
              {writeBook}
            </>
          ) : (
            <p>
              Every great shelf starts empty. Soon this one will hold stories no one else in the world could have written, with your
              child’s name on the cover.
            </p>
          )
        ) : (
          <p>
            Welcome! We’re so glad you’re here. A couple of quick grown-up steps keep your child safe, and then the storytelling can
            begin. Let’s get your family set up.
          </p>
        )}
      </PageHero>
      {locked ? (
        <Notice role="status" strong>
          Grown-up choices are locked on this device.
        </Notice>
      ) : null}
      {bookDeleted ? (
        <Notice role="status" strong>
          That book is deleted.
        </Notice>
      ) : null}
      {draft === "kept" ? (
        <Notice role="status" strong>
          Kept. We won’t delete that draft.
        </Notice>
      ) : draft === "failed" ? (
        <Notice role="status" tone="danger" strong>
          We couldn’t keep that draft. Please try again.
        </Notice>
      ) : null}
      {notices.length > 0 ? (
        // SS-115: drafts nobody has edited for 11 months are deleted at 12, after this warning.
        <Card aria-labelledby="retention-h" padding="md">
          <h2 id="retention-h" className="text-[22px] font-semibold">
            Drafts we’ll delete soon
          </h2>
          <p className="leading-relaxed text-ink-muted">
            Nobody has edited these drafts for 11 months. We delete drafts after 12 months without an edit. Keep any you want, and we’ll start
            counting again.
          </p>
          <ul className="flex flex-col gap-3">
            {notices.map((n) => (
              <li key={n.bookId} className="flex flex-wrap items-center justify-between gap-3 border-t border-line pt-3">
                <span>
                  <span className="font-strong">{bookName(bookOf.get(n.bookId) ?? n, "Untitled draft")}</span>
                  <span className="text-ink-muted"> · deleted on or after {dateLabel(n.deletesAfter)}</span>
                </span>
                <form action={keepDraftAction}>
                  <input type="hidden" name="bookId" value={n.bookId} />
                  <Button type="submit" variant="secondary">
                    Keep this draft
                  </Button>
                </form>
              </li>
            ))}
          </ul>
        </Card>
      ) : null}
      {!pin.isSet ? (
        // Set-up step 2 (SS-65), and the path for parents who signed up before the grown-up PIN existed.
        <Card aria-labelledby="pin-h" gap={2} padding="md">
          <h2 id="pin-h" className="text-[22px] font-semibold">
            Next: set your grown-up PIN
          </h2>
          <p className="leading-relaxed text-ink-muted">
            This is the key to the grown-up side. It’s a 4-digit PIN, separate from your password. You’ll need it to give or change consent, change AI levels,
            approve books and leave kid mode.
          </p>
          <Link href="/settings/grown-up-pin" className={`${buttonClass()} self-start`}>
            Set your grown-up PIN
          </Link>
        </Card>
      ) : null}
      {status.vpc ? (
        <>
          {consent === "recorded" ? (
            <Notice role="status" strong>
              Thank you. Your consent is recorded.
            </Notice>
          ) : null}
          <WaitingOnYou books={books} turns={turns} />
          <div className="flex flex-col gap-8 lg:flex-row lg:items-start">
            <div className="flex min-w-0 flex-1 flex-col gap-10">
              <section aria-labelledby="books-h" className="flex flex-col gap-4">
                <h2 id="books-h" className="text-[28px] leading-tight font-semibold">
                  Books
                </h2>
                {books.length === 0 ? (
                  <div className="flex flex-col items-center gap-4 rounded-card border-card border-line bg-white px-6 py-10 text-center">
                    {emptyShelfArt}
                    <p className="font-display text-[26px] leading-tight">Your first book starts here</p>
                    <p className="max-w-md leading-relaxed text-ink-muted">
                      There are two ways to begin. Hand over the device in kid mode and your child taps “Start a story”. Or write one for
                      them yourself: a bedtime tale, a family memory, the day the new puppy came home.
                    </p>
                    {writeBook}
                  </div>
                ) : (
                  <ul className="grid grid-cols-2 gap-x-4 gap-y-8 sm:gap-x-6 md:grid-cols-3 lg:grid-cols-2 xl:grid-cols-3">
                    {books.map((b) => {
                      const turn = turnOf.get(b.id);
                      return <BookCard key={b.id} book={b} turn={turn} owner={turn ? turnOwner(turn, children) : null} canShare={canShare} />;
                    })}
                  </ul>
                )}
              </section>
              <HowItWorks />
            </div>
            <aside className="flex flex-col gap-5 lg:w-80 lg:flex-none">
              <Card aria-labelledby="children-h" padding="md">
                <h2 id="children-h" className="text-[22px] font-semibold">
                  Children
                </h2>
                {children.length === 0 ? (
                  <p className="leading-relaxed text-ink-muted">Who’s the first author in your family? Add your child so they can sign in with their own animal and PIN, and start their own story.</p>
                ) : (
                  <ul className="flex flex-col gap-3">
                    {children.map((child) => (
                      <li key={child.id}>
                        <Link
                          href={`/family/children/${child.id}`}
                          className="flex items-center gap-3 rounded-card border-card border-transparent bg-paper p-3 transition-colors duration-150 hover:border-teal focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-focus motion-reduce:transition-none"
                        >
                          <ChildAvatar avatar={child.avatar} size={56} />
                          <span className="min-w-0">
                            <span className="block font-strong wrap-anywhere">{child.nickname}</span>
                            <span className="block text-sm text-ink-muted">
                              {ageBandLabels[child.ageBand].mode} · AI help: {aiLevelLabels[child.aiLevel].name}
                            </span>
                            <span className="block text-sm font-strong text-teal">See details</span>
                          </span>
                        </Link>
                      </li>
                    ))}
                  </ul>
                )}
                <Link href="/family/children?open=add#add" className={buttonClass(children.length === 0 ? "primary" : "secondary")}>
                  {plusIcon}
                  Add a child
                </Link>
                {children.length > 0 ? (
                  <TextLink href="/family/children" className="self-start">
                    See all your children
                  </TextLink>
                ) : null}
              </Card>
              <Card id="kid-mode" aria-labelledby="kid-mode-h" padding="md" className="scroll-mt-4">
                <h2 id="kid-mode-h" className="text-[22px] font-semibold">
                  Hand this device to your child
                </h2>
                <p className="leading-relaxed text-ink-muted">
                  Ready for some making time? Your child signs in with their avatar and PIN or secret pictures, and lands on their own
                  page with their own books. Your settings, orders and sharing stay locked on this device until you enter your
                  grown-up PIN.
                </p>
                {pin.isSet ? (
                  <form action={startKidModeAction}>
                    <Button type="submit" variant="secondary" className="w-full">
                      Start kid mode
                    </Button>
                  </form>
                ) : (
                  // You leave kid mode with the grown-up PIN (SS-65), so set one first.
                  <p className="font-strong">Set your grown-up PIN first, so you can get back to your settings.</p>
                )}
              </Card>
              <StorySparks />
            </aside>
          </div>
        </>
      ) : pin.isSet ? (
        <Card aria-labelledby="consent-h" gap={2} padding="md">
          <h2 id="consent-h" className="text-[22px] font-semibold">
            Next: verify you’re a parent
          </h2>
          <p className="leading-relaxed text-ink-muted">
            Nearly there! Before your child can use Storybook Studio, read our notice to parents and give your consent. It says exactly
            what we keep about your child, and what we never ask for.
          </p>
          <Link href="/consent" className={`${buttonClass()} self-start`}>
            Read the notice
          </Link>
        </Card>
      ) : null}
      {status.vpc ? null : <HowItWorks />}
    </main>
  );
}
