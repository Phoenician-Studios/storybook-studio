import {
  AccessDeniedError,
  bookDecisions,
  childSafetyCategories,
  flagDecisions,
  InvalidInputError,
  issueReviewPictureUrl,
  listReviewQueue,
  reviewReasonCodes,
  revisionKey,
  viewReviewPage,
  viewReviewText,
  type FlagDecision,
  type ReviewItemRef,
  type ReviewPage,
  type ReviewText,
} from "@storybook-studio/db/access";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { z } from "zod";
import { getBindings } from "@/lib/bindings";
import { decideReviewAction } from "@/lib/staff/actions";
import { categoryLabels, decisionLabels, fieldLabels, holdLabels, openDecisionLabels, reasonLabels, refusalLabels, sourceLabels, when } from "@/lib/staff/labels";
import { currentStaff } from "@/lib/staff/session";

export const metadata: Metadata = { title: "Review item" };

// Per request: it depends on the staff session and the item.
export const dynamic = "force-dynamic";

const params = z.strictObject({ kind: z.enum(["flag", "book"]), id: z.string().min(1).max(64) });
const query = z.object({
  show: z.enum(["text", "page", "picture"]).optional(),
  pageId: z.string().min(1).max(64).optional(),
  assetId: z.string().min(1).max(64).optional(),
  decided: z.string().optional(),
  error: z.string().max(40).optional(),
});

const buttonClass = "min-h-control rounded-control bg-teal px-4 font-strong text-white";
const linkClass = "inline-flex min-h-control items-center rounded-control border-card border-ink bg-white px-4 font-strong";
const selectClass = "min-h-control rounded-field border-card border-field bg-white px-3";

type Shown = { readonly kind: "text"; readonly texts: readonly ReviewText[] } | { readonly kind: "page"; readonly page: ReviewPage } | { readonly kind: "picture"; readonly url: string };

function DecisionForm({
  item,
  decision,
  revision,
  revisions,
}: {
  readonly item: ReviewItemRef;
  readonly decision: FlagDecision;
  readonly revision?: number;
  readonly revisions?: string;
}) {
  const id = item.kind === "flag" ? item.flagId : item.bookId;
  const selectId = `reason-${decision}`;
  return (
    <form action={decideReviewAction} className="flex flex-wrap items-end gap-3 rounded-card border border-line bg-white p-4">
      <input type="hidden" name="kind" value={item.kind} />
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="decision" value={decision} />
      {revision !== undefined ? <input type="hidden" name="revision" value={String(revision)} /> : null}
      {revisions !== undefined ? <input type="hidden" name="revisions" value={revisions} /> : null}
      <label htmlFor={selectId} className="flex flex-col gap-1 font-strong">
        {decisionLabels[decision]}: reason
        <select id={selectId} name="reasonCode" required className={selectClass} defaultValue="">
          <option value="" disabled>
            Pick a reason
          </option>
          {reviewReasonCodes[decision].map((code) => (
            <option key={code} value={code}>
              {reasonLabels[code] ?? code}
            </option>
          ))}
        </select>
      </label>
      <button type="submit" className={buttonClass}>
        {decisionLabels[decision]}
      </button>
    </form>
  );
}

// One queue item (SS-110): what it is (IDs, category, field, times), the
// book's words and pages on demand (each view audited by the data-access
// layer, nothing copied into the flag), and the decision forms. A reason code
// is required for every decision; there is no free-text note.
export default async function ReviewItemPage({
  params: rawParams,
  searchParams,
}: {
  params: Promise<{ kind: string; id: string }>;
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const staff = await currentStaff();
  if (staff === null) notFound();
  const p = params.safeParse(await rawParams);
  const q = query.safeParse(await searchParams);
  if (!p.success || !q.success) notFound();
  const item: ReviewItemRef = p.data.kind === "flag" ? { kind: "flag", flagId: p.data.id } : { kind: "book", bookId: p.data.id };
  const { db, media } = await getBindings();
  const ctx = { db, actor: staff };

  const queue = await listReviewQueue(ctx);
  const flag = item.kind === "flag" ? queue.flags.find((f) => f.flagId === item.flagId) : undefined;
  const held = item.kind === "book" ? queue.heldBooks.find((b) => b.bookId === item.bookId) : undefined;
  // Print QA (Codex, PR #45): a book can be in the queue only for its print
  // job (a failed preflight, say). Staff can then block it; there is no
  // hold to approve, and re-queueing a print file is the print pipeline's.
  const printJobs = item.kind === "book" ? queue.printJobs.filter((j) => j.bookId === item.bookId) : [];
  const printOnly = held === undefined && printJobs.length > 0;
  const base = `/admin/review/${item.kind}/${encodeURIComponent(p.data.id)}`;

  let shown: Shown | null = null;
  let viewError = false;
  try {
    if (q.data.show === "text") shown = { kind: "text", texts: await viewReviewText(ctx, item) };
    if (q.data.show === "page") shown = { kind: "page", page: await viewReviewPage(ctx, item, q.data.pageId === undefined ? {} : { pageId: q.data.pageId }) };
    if (q.data.show === "picture" && q.data.assetId !== undefined) shown = { kind: "picture", url: (await issueReviewPictureUrl(ctx, media, item, q.data.assetId)).url };
  } catch (error) {
    // Someone else's or a missing item looks the same: a 404. A bad page or asset ID is a plain message.
    if (error instanceof AccessDeniedError) notFound();
    if (!(error instanceof InvalidInputError)) throw error;
    viewError = true;
  }

  // A flag on stored text is approved only for the words on screen: the form
  // carries the revision shown, and the data-access layer refuses if it changed.
  const textBound = flag !== undefined && flag.field !== null && flag.field !== "suggestion";
  const shownRevision = shown?.kind === "text" ? shown.texts[0]?.revision : undefined;
  const safetyFlag = flag !== undefined && childSafetyCategories.includes(flag.category);
  // A held book marked for two reviewers needs two reviewers: whoever set it can't lift it,
  // and a hold the retention job set must be escalated first.
  const liftBlocked = held !== undefined && held.twoReviewers && (held.heldByMe || held.awaitingEscalation);
  // Lifting a hold accepts every word of the book as it is: the form carries
  // the revision of each text field on screen, and the data-access layer
  // refuses if any changed.
  const bookRevisions =
    item.kind === "book" && shown?.kind === "text"
      ? JSON.stringify(Object.fromEntries(shown.texts.filter((t) => t.field !== "suggestion").map((t) => [revisionKey(t), t.revision])))
      : undefined;
  const decisions: readonly FlagDecision[] =
    item.kind === "book"
      ? printOnly
        ? bookDecisions.filter((d) => d === "block")
        : bookDecisions.filter((d) =>
            d === "approve" ? !liftBlocked && bookRevisions !== undefined : d === "escalate" ? held?.awaitingEscalation === true : true,
          )
      : flagDecisions.filter((d) => !(d === "request_change" && safetyFlag) && !(d === "approve" && textBound && shownRevision === undefined));
  const approveNote =
    item.kind === "flag" && textBound && shownRevision === undefined
      ? "Show the text first: approving needs the words on screen."
      : liftBlocked
        ? held?.awaitingEscalation
          ? "A child-safety or escalated flag expired unresolved: escalate first, then a second reviewer can lift the hold."
          : "You set this hold: a second reviewer must lift it."
        : item.kind === "book" && held !== undefined && bookRevisions === undefined
          ? "Show the text first: lifting the hold accepts the book’s words as they are on screen."
          : null;

  return (
    <main className="mx-auto flex max-w-4xl flex-col gap-6 p-8">
      <Link href="/admin/review" className="font-strong underline">
        Back to the queue
      </Link>
      <h1 className="text-2xl font-semibold">{item.kind === "flag" ? "Flag" : "Held book"}</h1>
      {q.data.decided === "1" ? (
        <p role="status" className="rounded-card border border-line bg-white p-4 font-strong">
          Decision saved.
        </p>
      ) : null}
      {q.data.error !== undefined ? (
        <p role="alert" className="rounded-card border border-error bg-white p-4 font-strong text-error">
          {refusalLabels[q.data.error] ?? refusalLabels.failed}
        </p>
      ) : null}

      {flag !== undefined ? (
        <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1 rounded-card border border-line bg-white p-4">
          <dt className="font-strong">Category</dt>
          <dd>{categoryLabels[flag.category] ?? flag.category}</dd>
          <dt className="font-strong">Source</dt>
          <dd>{sourceLabels[flag.source] ?? flag.source}</dd>
          <dt className="font-strong">Where</dt>
          <dd>
            {flag.field !== null ? (fieldLabels[flag.field] ?? flag.field) : "No text field"}
            {flag.pagePosition !== null ? `, page ${flag.pagePosition + 1}` : ""}
          </dd>
          <dt className="font-strong">Flagged</dt>
          <dd>{when(flag.flaggedAt)}</dd>
          {flag.decision !== null ? (
            <>
              <dt className="font-strong">Status</dt>
              <dd>
                {openDecisionLabels[flag.decision] ?? flag.decision}
                {flag.escalatedByMe ? " by you: someone else must close it" : ""}
              </dd>
            </>
          ) : null}
          {flag.keptForPrivatePrint ? (
            <>
              <dt className="font-strong">Parent</dt>
              <dd>Kept it for a private print. Share links and the gallery still need your decision</dd>
            </>
          ) : null}
        </dl>
      ) : null}
      {held !== undefined ? (
        <p className="rounded-card border border-line bg-white p-4">
          {holdLabels[held.hold] ?? held.hold}, since {when(held.heldSince)}
          {held.twoReviewers ? " · two reviewers needed" : ""}
        </p>
      ) : null}
      {printJobs.length > 0 ? (
        <ul className="flex flex-col gap-2">
          {printJobs.map((j) => (
            <li key={j.printJobId} className="rounded-card border border-line bg-white p-4">
              {j.reason === "preflight_failed" ? "Print file failed its checks" : "Print job on a book with an open flag or a hold"} · status {j.status} · queued{" "}
              {when(j.queuedAt)}
            </li>
          ))}
        </ul>
      ) : null}
      {printOnly ? (
        <p className="rounded-card border border-line bg-white p-4">
          Block the book if it shouldn’t print. Fixing and re-queueing the print file happens in the print pipeline.
        </p>
      ) : null}
      {flag === undefined && held === undefined && !printOnly ? (
        <p className="rounded-card border border-line bg-white p-4">This item isn’t waiting for a decision right now.</p>
      ) : null}

      <section aria-labelledby="context-h" className="flex flex-col gap-3">
        <h2 id="context-h" className="text-xl font-semibold">
          The book, on demand
        </h2>
        <p className="text-sm text-ink-muted">Each view is read live from the book and recorded in the audit log.</p>
        <div className="flex flex-wrap gap-3">
          <Link className={linkClass} href={`${base}?show=text`}>
            Show the text
          </Link>
          {item.kind === "flag" && flag?.pagePosition !== null ? (
            <Link className={linkClass} href={`${base}?show=page`}>
              Show the page
            </Link>
          ) : null}
          {flag !== undefined && flag.assetId !== null ? (
            // SS-107: the image moderation hid. Only staff can open it, through this audited, short-lived link.
            <Link className={linkClass} href={`${base}?show=picture&assetId=${encodeURIComponent(flag.assetId)}`}>
              Show the flagged image
            </Link>
          ) : null}
        </div>
        {viewError ? <p role="alert">That page or picture isn’t part of this book.</p> : null}
        {shown?.kind === "text" ? (
          <ul className="flex flex-col gap-2">
            {shown.texts.map((t) => (
              <li key={`${t.field}-${t.pageId ?? "book"}`} className="rounded-card border border-line bg-white p-4">
                <span className="block text-sm font-strong">
                  {fieldLabels[t.field] ?? t.field}
                  {t.pagePosition !== null ? `, page ${t.pagePosition + 1}` : ""}
                </span>
                <span className="whitespace-pre-wrap">{t.text ?? "Not stored yet: suggestions are saved by their own feature."}</span>
                {item.kind === "book" && t.pageId !== null ? (
                  <Link className="mt-2 block font-strong underline" href={`${base}?show=page&pageId=${encodeURIComponent(t.pageId)}`}>
                    Show this page
                  </Link>
                ) : null}
              </li>
            ))}
          </ul>
        ) : null}
        {shown?.kind === "page" ? (
          <div className="flex flex-col gap-2 rounded-card border border-line bg-white p-4">
            <span className="text-sm font-strong">
              Page {shown.page.position + 1} · layout {shown.page.layout}
              {shown.page.writerAgeBand !== null ? ` · writer aged ${shown.page.writerAgeBand}` : ""}
            </span>
            <span className="whitespace-pre-wrap">{shown.page.text}</span>
            {shown.page.shownAssetId !== null ? (
              <Link className="font-strong underline" href={`${base}?show=picture&assetId=${encodeURIComponent(shown.page.shownAssetId)}`}>
                {shown.page.shownIsAiVersion ? "Show the picture in the book (an AI version)" : "Show the drawing in the book"}
              </Link>
            ) : (
              <span className="text-sm text-ink-muted">No drawing on this page.</span>
            )}
            {shown.page.shownIsAiVersion && shown.page.drawingAssetId !== null ? (
              <Link className="font-strong underline" href={`${base}?show=picture&assetId=${encodeURIComponent(shown.page.drawingAssetId)}`}>
                Show the child’s original drawing
              </Link>
            ) : null}
          </div>
        ) : null}
        {shown?.kind === "picture" ? (
          // A signed, short-lived URL for this one drawing (SS-32); plain <img>, no optimiser.
          // eslint-disable-next-line @next/next/no-img-element
          <img src={shown.url} alt="The picture under review" className="max-w-full rounded-card border border-line bg-white" />
        ) : null}
      </section>

      {flag !== undefined || held !== undefined || printOnly ? (
        <section aria-labelledby="decide-h" className="flex flex-col gap-3">
          <h2 id="decide-h" className="text-xl font-semibold">
            Decide
          </h2>
          {approveNote !== null ? <p className="rounded-card border border-line bg-white p-4 font-strong">{approveNote}</p> : null}
          {decisions.map((d) => (
            <DecisionForm
              key={d}
              item={item}
              decision={d}
              {...(d === "approve" && shownRevision !== undefined && item.kind === "flag" ? { revision: shownRevision } : {})}
              {...(d === "approve" && bookRevisions !== undefined ? { revisions: bookRevisions } : {})}
            />
          ))}
        </section>
      ) : null}
    </main>
  );
}
