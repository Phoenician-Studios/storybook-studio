import { getConsentStatus, getGrownUpPinStatus, listChildProfiles, listFamilyBooks, listFamilyTurns, listRetentionNotices } from "@storybook-studio/db/access";
import { turnSentence } from "@/components/editor/TurnPanel";
import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { SignOutButton } from "@/components/account/SignOutButton";
import { currentParent } from "@/lib/auth";
import { getBindings } from "@/lib/bindings";
import { startKidModeAction } from "@/lib/kids/actions";
import { startStoryAction } from "@/lib/planner/actions";
import { keepDraftAction } from "@/lib/retention/actions";

export const metadata: Metadata = { title: "Family" };

// Per request: it depends on the session and the family's consent.
export const dynamic = "force-dynamic";

// Placeholder for the family bookshelf (a later ticket). The (parent) layout
// lets only a signed-in, verified parent reach it (SS-60). Until the family
// has verifiable parental consent (SS-61), it points the parent to the notice
// and consent step; the server refuses child data either way.
export default async function FamilyPage({
  searchParams,
}: {
  readonly searchParams: Promise<{ consent?: string; locked?: string; draft?: string }>;
}) {
  const parent = await currentParent();
  if (!parent) redirect("/sign-in");
  const { db } = await getBindings();
  const ctx = { db, actor: parent };
  const [status, pin, notices, books, turns, children] = await Promise.all([
    getConsentStatus(ctx, parent.familyId),
    getGrownUpPinStatus(ctx, parent.familyId),
    // Retention warnings (SS-115): the channel that works today, until an email provider is set up.
    listRetentionNotices(ctx, parent.familyId),
    // The family's books (SS-87: who works on each); the full bookshelf is a later ticket.
    listFamilyBooks(ctx, parent.familyId),
    // Whose turn it is on each book (SS-89): the in-app side of the turn alerts.
    listFamilyTurns(ctx, parent.familyId),
    listChildProfiles(ctx, parent.familyId),
  ]);
  const turnOf = new Map(turns.map((t) => [t.bookId, t]));
  const whose = (t: (typeof turns)[number]) => {
    if (t.isMine) return "Your turn";
    if (t.next.kind === "child") {
      const id = t.next.childProfileId;
      return `${children.find((c) => c.id === id)?.nickname ?? "A child"}’s turn`;
    }
    return "Another grown-up’s turn";
  };
  const { consent, locked, draft } = await searchParams;
  const dateLabel = (at: Date) => at.toLocaleDateString("en-US", { dateStyle: "long", timeZone: "UTC" });

  return (
    <main className="mx-auto flex max-w-2xl flex-col gap-5 p-8 text-ink">
      <h1 className="text-2xl font-semibold">Family</h1>
      {locked ? (
        <p role="status" className="rounded-card border border-line bg-white p-4 font-strong">
          Grown-up choices are locked on this device.
        </p>
      ) : null}
      {draft === "kept" ? (
        <p role="status" className="rounded-card border border-line bg-white p-4 font-strong">
          Kept. We won’t delete that draft.
        </p>
      ) : draft === "failed" ? (
        <p role="status" className="rounded-card border border-line bg-white p-4 font-strong">
          We couldn’t keep that draft. Please try again.
        </p>
      ) : null}
      {notices.length > 0 ? (
        // SS-115: drafts nobody has edited for 11 months are deleted at 12, after this warning.
        <section aria-labelledby="retention-h" className="flex flex-col gap-3 rounded-card border-card border-line bg-white p-5">
          <h2 id="retention-h" className="text-lg font-semibold">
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
                  <span className="font-strong">{n.title.trim() || "Untitled draft"}</span>
                  <span className="text-ink-muted"> · deleted on or after {dateLabel(n.deletesAfter)}</span>
                </span>
                <form action={keepDraftAction}>
                  <input type="hidden" name="bookId" value={n.bookId} />
                  <button
                    type="submit"
                    className="min-h-control rounded-control bg-teal px-5 font-strong text-white focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-focus"
                  >
                    Keep this draft
                  </button>
                </form>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {!pin.isSet ? (
        // Set-up step 2 (SS-65), and the path for parents who signed up before the grown-up PIN existed.
        <section aria-labelledby="pin-h" className="flex flex-col gap-2 rounded-card border-card border-line bg-white p-5">
          <h2 id="pin-h" className="text-lg font-semibold">
            Next: set your grown-up PIN
          </h2>
          <p className="leading-relaxed text-ink-muted">
            A 4-digit PIN, separate from your password. You’ll need it to give or change consent, change AI levels,
            approve books and leave kid mode.
          </p>
          <Link href="/settings/grown-up-pin" className="self-start font-strong text-teal">
            Set your grown-up PIN
          </Link>
        </section>
      ) : null}
      {status.vpc ? (
        <>
          {consent === "recorded" ? (
            <p role="status" className="rounded-card border border-line bg-white p-4 font-strong">
              Thank you. Your consent is recorded.
            </p>
          ) : null}
          <section aria-labelledby="books-h" className="flex flex-col gap-2 rounded-card border border-line bg-white p-5">
            <h2 id="books-h" className="text-lg font-semibold">
              Your family’s books
            </h2>
            {books.length === 0 ? (
              <p className="text-sm text-ink-muted">No books yet. Your child starts one with “Start a story” in kid mode, or you can write one for them.</p>
            ) : (
              <ul className="flex flex-col gap-2">
                {books.map((b) => (
                  <li key={b.id} className="flex flex-wrap items-center gap-3">
                    <span className="font-strong">{b.title || "Untitled story"}</span>
                    {turnOf.has(b.id) ? (
                      <span data-testid="book-turn" className="rounded-full border border-line bg-paper px-3 py-1 text-sm">
                        {whose(turnOf.get(b.id)!)}: {turnSentence(turnOf.get(b.id)!, "theirs")}
                      </span>
                    ) : null}
                    <Link href={`/books/${encodeURIComponent(b.id)}/people`} className="font-strong text-teal">
                      Who’s making it
                    </Link>
                    {b.mode === "parent" ? (
                      <Link href={`/books/${encodeURIComponent(b.id)}/plan`} className="font-strong text-teal">
                        Plan it
                      </Link>
                    ) : null}
                    {b.status === "approved" || b.status === "printed" ? (
                      // The web flipbook viewer (SS-102): approved books only.
                      <Link href={`/books/${encodeURIComponent(b.id)}/read`} className="font-strong text-teal">
                        Read it
                      </Link>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
            {/* Parent-authored books (SS-69): the parent board with its templates. */}
            <form action={startStoryAction} className="pt-2">
              <button type="submit" className="min-h-control rounded-control bg-teal px-5 font-strong text-white focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-focus">
                Write a book for your child
              </button>
            </form>
          </section>
          <Link href="/family/children" className="self-start font-strong text-teal">
            Your children and their AI help
          </Link>
          <section aria-labelledby="kid-mode-h" className="flex flex-col gap-2 rounded-card border border-line bg-white p-5">
            <h2 id="kid-mode-h" className="text-lg font-semibold">
              Hand this device to your child
            </h2>
            <p className="leading-relaxed text-ink-muted">
              Your child signs in with their avatar and PIN or secret pictures. Your settings, orders and sharing stay locked
              on this device until you enter your grown-up PIN.
            </p>
            {pin.isSet ? (
              <form action={startKidModeAction}>
                <button
                  type="submit"
                  className="min-h-control rounded-control bg-teal px-5 font-strong text-white focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-focus"
                >
                  Start kid mode
                </button>
              </form>
            ) : (
              // You leave kid mode with the grown-up PIN (SS-65), so set one first.
              <p className="font-strong">Set your grown-up PIN first, so you can get back to your settings.</p>
            )}
          </section>
        </>
      ) : pin.isSet ? (
        <section aria-labelledby="consent-h" className="flex flex-col gap-2 rounded-card border-card border-line bg-white p-5">
          <h2 id="consent-h" className="text-lg font-semibold">
            Next: verify you’re a parent
          </h2>
          <p className="leading-relaxed text-ink-muted">
            Before your child can use Storybook Studio, read our notice to parents and give your consent.
          </p>
          <Link href="/consent" className="self-start font-strong text-teal">
            Read the notice
          </Link>
        </section>
      ) : null}
      <Link href="/settings/consent" className="self-start font-strong text-teal">
        Your consent record
      </Link>
      <Link href="/settings/privacy" className="self-start font-strong text-teal">
        Your children’s data
      </Link>
      {pin.isSet ? (
        <Link href="/settings/grown-up-pin" className="self-start font-strong text-teal">
          Your grown-up PIN
        </Link>
      ) : null}
      <div>
        <SignOutButton />
      </div>
    </main>
  );
}
