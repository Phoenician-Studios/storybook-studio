import { getChildDataOverview, getConsentStatus, getGrownUpPinStatus, listFamilyShareLinks, type ChildDataView } from "@storybook-studio/db/access";
import { accountDeletionKeeps, isSeparateConsentPurpose, type SeparateConsentPurpose } from "@storybook-studio/policy";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { ChildAvatar } from "@/components/children/ChildAvatar";
import { SeparateConsentToggles } from "@/components/consent/SeparateConsentToggles";
import { checkboxClass } from "@/components/consent/VerifyFields";
import { GrownUpPinGate } from "@/components/grownUp/GrownUpPinGate";
import { currentParent } from "@/lib/auth";
import { getBindings } from "@/lib/bindings";
import { ageBandLabels, aiFeatureLabels, aiLevelLabels } from "@/lib/children/labels";
import { setSeparateConsentAction } from "@/lib/consent/actions";
import { deleteAccountAction, deleteChildProfileAction } from "@/lib/privacy/actions";
import { shareLinksOpenFor } from "@/lib/share/open";
import { ShareLinkList } from "@/components/share/ShareLinkList";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { Notice } from "@/components/ui/Notice";
import { TextLink, textLinkClass } from "@/components/ui/TextLink";

export const metadata: Metadata = { title: "Your children’s data" };

// Per request: it depends on the session and the family's data.
export const dynamic = "force-dynamic";

const errors: Record<string, string> = {
  confirm: "Tick the box to confirm the deletion.",
  pin: "Enter your grown-up PIN first.",
  failed: "We couldn’t delete that. Please try again.",
  // A legal hold (SS-66). Deliberately says nothing about why.
  held: "We can’t delete this right now. Please contact us and we’ll help.",
};

// Deleting the whole account (SS-165).
const accountErrors: Record<string, string> = {
  confirm: "Enter your password and tick the box to confirm.",
  pin: "Enter your grown-up PIN first.",
  wrong_password: "That isn’t your account password. Try again.",
  rate_limited: "Too many tries. Wait 15 minutes, then try again.",
  failed: "We couldn’t delete your account. Please try again.",
  // A legal hold. Deliberately says nothing about why.
  held: "We can’t delete this right now. Please contact us and we’ll help.",
};

// The download ZIP (SS-166).
const exportErrors: Record<string, string> = {
  pin: "Enter your grown-up PIN first.",
  too_large: "There’s too much to fit in one download. Download the words and lists below, and contact us for the drawings and recordings.",
  rate_limited: "You’ve made a lot of downloads today. Please try again tomorrow.",
  failed: "We couldn’t make your download. Please try again.",
};

const toggleErrors: Record<string, string> = {
  failed: "We couldn’t save that change. Please try again.",
  invalid: "We couldn’t save that change. Please try again.",
  vpc: "Give parental consent first. These options unlock once you have.",
  pin: "Enter your grown-up PIN first.",
};

const fileKinds: Record<string, string> = {
  drawing: "Drawing",
  upload: "Photo of a paper drawing",
  narration: "Narration recording",
  cover_image: "Cover picture",
  author_image: "Author picture",
  snapshot: "Saved version",
  print_pdf: "Print file",
};

const bookStatuses: Record<string, string> = { draft: "Draft", review: "Waiting for your approval", approved: "Approved", printed: "Printed" };

const day = (value: Date) => value.toLocaleDateString("en-US", { dateStyle: "medium" });

function ChildData({ data, unlocked }: { readonly data: ChildDataView; readonly unlocked: boolean }) {
  const { profile, books, uploads, aiUse, shareLinks } = data;
  const band = ageBandLabels[profile.ageBand];
  const headingId = `child-${profile.id}-h`;
  const ownBooks = books.filter((b) => b.onlyThisChild).length;
  return (
    <Card aria-labelledby={headingId} gap={4}>
      <div className="flex items-center gap-3">
        <ChildAvatar avatar={profile.avatar} />
        <div>
          <h2 id={headingId} className="text-[22px] font-semibold">
            {profile.nickname}
          </h2>
          <p className="text-sm text-ink-muted">
            {band.mode} · {band.ages}
          </p>
        </div>
      </div>

      <div className="flex flex-col gap-2">
        <h3 className="text-lg font-semibold">Profile</h3>
        <dl className="grid grid-cols-[max-content_1fr] gap-x-6 gap-y-1">
          <dt className="font-strong">Nickname</dt>
          <dd>{profile.nickname}</dd>
          <dt className="font-strong">Age band</dt>
          <dd>{band.ages}</dd>
          <dt className="font-strong">Avatar</dt>
          <dd>A picture you picked from our set (never a photo)</dd>
          <dt className="font-strong">PIN</dt>
          <dd>Stored only as a scrambled code we can’t read back</dd>
          <dt className="font-strong">AI help</dt>
          <dd>{aiLevelLabels[profile.aiLevel].name} (your setting)</dd>
        </dl>
      </div>

      <div className="flex flex-col gap-2">
        <h3 className="text-lg font-semibold">Books</h3>
        {books.length === 0 ? (
          <p className="text-ink-muted">No books yet.</p>
        ) : (
          <ul className="flex flex-col gap-1">
            {books.map((b) => (
              <li key={b.id} className="flex flex-wrap gap-x-3">
                <span className="font-strong">{b.title || "Untitled book"}</span>
                <span className="text-ink-muted">{bookStatuses[b.status] ?? b.status}</span>
                <span className="text-ink-muted">
                  {b.pagesByChild} {b.pagesByChild === 1 ? "page" : "pages"} by {profile.nickname}
                </span>
                <span className="text-ink-muted">Last changed {day(b.lastEditedAt)}</span>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="flex flex-col gap-2">
        <h3 className="text-lg font-semibold">Drawings and files</h3>
        {uploads.length === 0 ? (
          <p className="text-ink-muted">No drawings or files yet.</p>
        ) : (
          <ul className="flex flex-col gap-1">
            {uploads.map((u) => (
              <li key={u.id} className="flex flex-wrap gap-x-3">
                <span className="font-strong">{fileKinds[u.kind] ?? u.kind}</span>
                <span className="text-ink-muted">{day(u.createdAt)}</span>
                {u.status === "pending" ? <span className="text-ink-muted">Upload not finished</span> : null}
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="flex flex-col gap-2">
        <h3 className="text-lg font-semibold">AI help log</h3>
        {aiUse.built ? (
          aiUse.entries.length === 0 ? (
            <p className="text-ink-muted">No AI help used yet.</p>
          ) : (
            <ul className="flex flex-col gap-1">
              {aiUse.entries.map((e, i) => (
                <li key={i} className="flex flex-wrap gap-x-3">
                  <span className="font-strong">{aiFeatureLabels[e.feature] ?? e.feature}</span>
                  <span className="text-ink-muted">{e.madeBy === "child"
                      ? `used by ${profile.nickname}`
                      : e.madeBy === "another_child"
                        ? "used by another child on their page"
                        : "used by a grown-up on their page"}</span>
                  <span className="text-ink-muted">{e.model}</span>
                  <span className="text-ink-muted">{day(e.occurredAt)}</span>
                </li>
              ))}
            </ul>
          )
        ) : (
          <p className="text-ink-muted">
            Nothing to show: the AI helpers aren’t switched on yet, so no AI use is recorded. Once they are, each use is
            listed here (which helper, which page, which model, when), never the content.
          </p>
        )}
      </div>

      <div className="flex flex-col gap-2">
        <h3 className="text-lg font-semibold">Share links</h3>
        {shareLinks.length === 0 ? (
          <p className="text-ink-muted">No private share links to {profile.nickname}’s books.</p>
        ) : (
          <ul className="flex flex-col gap-1">
            {shareLinks.map((l, i) => (
              <li key={i} className="flex flex-wrap gap-x-3">
                <span className="font-strong">{books.find((b) => b.id === l.bookId)?.title || "Untitled book"}</span>
                <span className="text-ink-muted">Made {day(l.createdAt)}</span>
                <span className="text-ink-muted">{l.revokedAt === null ? `Stops working ${day(l.expiresAt)}` : "Turned off"}</span>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div id={`delete-${profile.id}`} className="flex flex-col gap-3 rounded-card border-card border-line p-4">
        <h3 className="text-lg font-semibold text-danger-dark">Delete {profile.nickname}’s profile</h3>
        <p className="leading-relaxed text-ink-muted">
          Deletes {profile.nickname}’s profile, the pages they made, their drawings and files
          {ownBooks > 0 ? `, and ${ownBooks === 1 ? "the book" : `the ${ownBooks} books`} only they worked on` : ""}. Books
          shared with others stay, without {profile.nickname}’s pages. This can’t be undone. Printed books you own aren’t
          affected.
        </p>
        {unlocked ? (
          <form action={deleteChildProfileAction} className="flex flex-col gap-3">
            <input type="hidden" name="childProfileId" value={profile.id} />
            <label className="flex min-h-control items-start gap-3 font-strong">
              <input type="checkbox" name="confirmDelete" value="yes" required className={checkboxClass} />
              I want to delete {profile.nickname}’s profile and everything they made
            </label>
            <Button type="submit" variant="danger" className="self-start">
              Delete {profile.nickname}’s profile
            </Button>
          </form>
        ) : (
          <p className="font-strong">Enter your grown-up PIN above to delete.</p>
        )}
      </div>
    </Card>
  );
}

// The parent privacy dashboard (SS-66, "Your data" on the Settings mockup
// board): everything held about each child, deleting a child's profile, and
// the separate-consent toggles. Read and changed through the policy layer,
// for the signed-in parent's own family; every change needs the grown-up PIN.
export default async function PrivacyPage({
  searchParams,
}: {
  readonly searchParams: Promise<{
    deleted?: string;
    error?: string;
    saved?: string;
    toggleError?: string;
    pinError?: string;
    accountError?: string;
    exportError?: string;
  }>;
}) {
  const parent = await currentParent();
  if (!parent) redirect("/sign-in");
  const { db } = await getBindings();
  const ctx = { db, actor: parent };
  const [overview, status, pin] = await Promise.all([
    getChildDataOverview(ctx, parent.familyId),
    getConsentStatus(ctx, parent.familyId),
    getGrownUpPinStatus(ctx, parent.familyId),
  ]);
  // Which links work now, and when each was opened (SS-105). For the parent
  // only: not in a staff view. With the feature off no link opens, so none is listed.
  const shareLinks = parent.staffView === undefined && (await shareLinksOpenFor(parent.familyId)) ? await listFamilyShareLinks(ctx, parent.familyId) : null;
  const { deleted, error, saved, toggleError, pinError, accountError, exportError } = await searchParams;
  const exportMessage = exportError ? (exportErrors[exportError] ?? exportErrors.failed ?? null) : null;
  const accountMessage = accountError ? (accountErrors[accountError] ?? accountErrors.failed ?? null) : null;
  const message = error ? (errors[error] ?? errors.failed ?? null) : null;
  const toggleMessage = toggleError ? (toggleErrors[toggleError] ?? null) : null;
  const granted = new Set<SeparateConsentPurpose>(status.granted.filter(isSeparateConsentPurpose));

  return (
    <main className="mx-auto flex max-w-3xl flex-col gap-6 px-4 py-8 text-ink sm:px-8">
      <div className="flex flex-col gap-1.5">
        <TextLink href="/family" className="self-start">
          Back to your family
        </TextLink>
        <h1 className="text-[32px] font-semibold">Your children’s data</h1>
        <p className="leading-relaxed text-ink-muted">
          Everything we keep about each of your children. You can look at it, delete it, or stop us sharing it, at any
          time, even after you withdraw consent.
        </p>
      </div>

      {overview.scheduledDeletion ? (
        <Card aria-labelledby="pending-h" gap={2} padding="md">
          <h2 id="pending-h" className="text-lg font-semibold text-danger-dark">
            Everything here will be deleted on {day(overview.scheduledDeletion)}
          </h2>
          <p className="leading-relaxed text-ink-muted">
            You withdrew your consent, so we’ve stopped collecting and using your children’s information. Download it
            before then if you want to keep a copy. To keep it here instead, give your consent again before that date.
          </p>
          <TextLink href="/consent" className="self-start">
            Give consent again
          </TextLink>
        </Card>
      ) : null}

      {deleted ? (
        <Notice role="status">
          Deleted. It’s gone from our app straight away. Copies in our backups are removed within 30 days.
        </Notice>
      ) : null}

      <p role="alert" aria-live="assertive" className="font-strong text-error empty:hidden">
        {message ?? ""}
      </p>

      {!pin.unlocked ? (
        <GrownUpPinGate status={pin} next="/settings/privacy" purpose="download or delete your children’s data or the account, or change what we share" error={pinError} />
      ) : null}

      {overview.children.length === 0 ? (
        <Card as="div">
          <p className="text-ink-muted">You haven’t added any children, so we hold no information about a child.</p>
        </Card>
      ) : (
        overview.children.map((data) => <ChildData key={data.profile.id} data={data} unlocked={pin.unlocked} />)
      )}

      {shareLinks === null ? null : <ShareLinkList title="Private share links that are on" links={shareLinks} />}

      <Card id="privacy" aria-labelledby="privacy-h" gap={1}>
        <h2 id="privacy-h" className="text-[22px] font-semibold">
          Privacy and sharing
        </h2>
        <p className="mb-2 leading-relaxed text-ink-muted">
          Turn any of these off and it stops straight away, on our servers as well as in the app.
        </p>
        <p role="status" aria-live="polite" className="min-h-6 font-strong text-success">
          {saved && !toggleMessage ? "Saved." : ""}
        </p>
        <p role="alert" aria-live="assertive" className="font-strong text-error empty:hidden">
          {toggleMessage ?? ""}
        </p>
        <SeparateConsentToggles
          granted={granted}
          vpcGiven={status.vpc !== null}
          locked={!pin.unlocked}
          action={setSeparateConsentAction}
          returnTo="/settings/privacy"
        />
        <TextLink href="/settings/consent" className="mt-2 self-start">
          Your consent record, and withdrawing consent
        </TextLink>
      </Card>

      <Card id="download" aria-labelledby="download-h">
        <h2 id="download-h" className="text-[22px] font-semibold">
          Download everything
        </h2>
        <p className="leading-relaxed text-ink-muted">
          A ZIP file with each child’s profile, the words of their pages, and their drawings and narration recordings.
          Keep it, or take it elsewhere. We delete our copy as soon as your download finishes, and always within 24
          hours.
        </p>
        <p role="alert" aria-live="assertive" className="font-strong text-error empty:hidden">
          {exportMessage ?? ""}
        </p>
        {pin.unlocked ? (
          <div className="flex flex-col gap-3">
            {/* A plain form post (not a server action): the browser follows the redirect and saves the file. */}
            <form action="/settings/privacy/export/archive" method="post">
              <Button type="submit" variant="secondary">
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true">
                  <path d="M12 4v11M7 10l5 5 5-5M5 20h14" />
                </svg>
                Download everything (books, drawings, recordings)
              </Button>
            </form>
            <p className="text-sm leading-relaxed text-ink-muted">
              It can take a minute to put together. Only the words and lists?{" "}
              <a href="/settings/privacy/export" download className={textLinkClass}>
                Download a smaller file without the drawings
              </a>
              .
            </p>
          </div>
        ) : (
          <p className="font-strong">Enter your grown-up PIN above to download.</p>
        )}
      </Card>

      <Card id="delete-account" aria-labelledby="delete-account-h">
        <h2 id="delete-account-h" className="text-[22px] font-semibold text-danger-dark">
          Delete the whole account
        </h2>
        <p className="leading-relaxed text-ink-muted">
          Deletes everything about your children (their profiles, books, drawings and recordings) and your parent
          account, straight away, and signs you out. Files leave our storage within 7 days, always within 30, and our
          backups within 30 days. This can’t be undone. Printed books you own aren’t affected. Download your
          children’s data first if you want a copy.
        </p>
        <div className="flex flex-col gap-1">
          <h3 className="text-lg font-semibold">What we keep, and why</h3>
          <ul className="flex list-disc flex-col gap-1 pl-5 leading-relaxed">
            {accountDeletionKeeps.map((k) => (
              <li key={k.id}>
                <span className="font-strong">{k.data}</span>: {k.keptFor.toLowerCase()}. {k.why}.
              </li>
            ))}
          </ul>
        </div>
        <p role="alert" aria-live="assertive" className="font-strong text-error empty:hidden">
          {accountMessage ?? ""}
        </p>
        {pin.unlocked ? (
          <form action={deleteAccountAction} className="flex flex-col gap-3">
            <label htmlFor="delete-account-password" className="font-strong">
              Your account password
            </label>
            <input
              id="delete-account-password"
              name="password"
              type="password"
              autoComplete="current-password"
              required
              maxLength={128}
              className="min-h-control max-w-sm rounded-field border-card border-field bg-white px-3 text-ink focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-focus"
            />
            <label className="flex min-h-control items-start gap-3 font-strong">
              <input type="checkbox" name="confirmDeleteAccount" value="yes" required className={checkboxClass} />
              I want to delete the whole account, my children’s profiles and everything they made
            </label>
            <Button type="submit" variant="danger" className="self-start">
              Delete the whole account
            </Button>
          </form>
        ) : (
          <p className="font-strong">Enter your grown-up PIN above to delete the account.</p>
        )}
      </Card>

      <Card aria-labelledby="keep-h" gap={2}>
        <h2 id="keep-h" className="text-[22px] font-semibold">
          How long we keep things
        </h2>
        <p className="leading-relaxed text-ink-muted">
          What you delete here leaves our app at once, and the files leave our storage the same day or, if something
          goes wrong, the next night. Our backups keep a copy for up to 30 days, then it’s gone. If we ever have to
          restore a backup, we delete again what you had deleted.
        </p>
        <TextLink href="/consent" className="self-start">
          Read the full notice, with our retention schedule
        </TextLink>
      </Card>
    </main>
  );
}
