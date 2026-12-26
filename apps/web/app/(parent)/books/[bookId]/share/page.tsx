import {
  AccessDeniedError,
  checkBookForRelease,
  getBook,
  getConsentStatus,
  getGrownUpPinStatus,
  listShareLinks,
  type ReleaseCheck,
  type ReleasePictureOptions,
  type ShareLinkView,
} from "@storybook-studio/db/access";
import { retentionPeriods } from "@storybook-studio/policy";
import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import type { ReactNode } from "react";
import { AiDemoNotice } from "@/components/ai/AiDemoNotice";
import { GrownUpPinGate } from "@/components/grownUp/GrownUpPinGate";
import { NotedPictures } from "@/components/preview/NotedPictures";
import { ShareLinkCreator } from "@/components/share/ShareLinkCreator";
import { ShareLinkList } from "@/components/share/ShareLinkList";
import { Card } from "@/components/ui/Card";
import { FlashToast } from "@/components/toast/FlashToast";
import { Notice } from "@/components/ui/Notice";
import { BackLink } from "@/components/ui/BackLink";
import { TextLink } from "@/components/ui/TextLink";
import { currentParent } from "@/lib/auth";
import { getBindings } from "@/lib/bindings";
import { bookSharePathFor } from "@/lib/grownUp/paths";
import { imageModerationDemoOn, releasePictureOptions } from "@/lib/moderation/server";
import { loadNotedPicturesView, type NotedPictureView } from "@/lib/preview/notedPicturesView";
import { shareLinksOpenFor } from "@/lib/share/open";
import { PageHero } from "@/components/parent/PageHero";

export const metadata: Metadata = { title: "Share with family" };

// Per request: it depends on the session, the book and the consents.
export const dynamic = "force-dynamic";

// A book's private family share links (SS-103, docs/share-links.md; Settings
// board, "Private family share links"): the links there are, each with "Turn
// off", and a new one behind the share_links consent and the grown-up PIN.
// Before a new link, the parent sees the pictures the safety check noted
// (SS-205), as at approval. The actor is the verified parent session; someone
// else's book, a missing one, and the feature switched off are all "not
// found". Everything shown here is checked again when a link is made.
export default async function BookSharePage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ bookId: string }>;
  readonly searchParams: Promise<{ pinError?: string; off?: string; offError?: string }>;
}) {
  const { bookId } = await params;
  const parent = await currentParent();
  if (!parent) redirect("/sign-in");
  const here = bookSharePathFor(bookId);
  if (here === null || !(await shareLinksOpenFor(parent.familyId))) notFound();
  const { db, media } = await getBindings();
  const ctx = { db, actor: parent };
  const query = await searchParams;

  let book: Awaited<ReturnType<typeof getBook>>;
  let links: readonly ShareLinkView[];
  try {
    book = await getBook(ctx, bookId);
    links = await listShareLinks(ctx, bookId);
  } catch (error) {
    if (error instanceof AccessDeniedError) notFound();
    throw error;
  }
  const [pin, consent] = await Promise.all([getGrownUpPinStatus(ctx, parent.familyId), getConsentStatus(ctx, parent.familyId)]);
  const consented = consent.granted.includes("vpc") && consent.granted.includes("share_links");
  const approved = () => book.status === "approved" || book.status === "printed";

  let check: ReleaseCheck | null = null;
  let notedPictures: readonly NotedPictureView[] = [];
  let pictures: ReleasePictureOptions = {};
  if (consented && approved() && pin.unlocked && parent.grownUpPinVerified) {
    try {
      pictures = await releasePictureOptions(ctx, parent.familyId, bookId);
      check = await checkBookForRelease(ctx, bookId, "book.createShareLink", pictures);
      notedPictures = await loadNotedPicturesView(ctx, media, bookId, book.originalArtSpread, "book.createShareLink");
      // Checking the words and pictures can send an approved book back to review.
      book = await getBook(ctx, bookId);
    } catch (error) {
      // The gate closed in between: ask for the PIN again.
      if (!(error instanceof AccessDeniedError)) throw error;
      check = null;
    }
  }
  const demoNotice = pictures.picturesMustPass === true && (await imageModerationDemoOn());
  const days = retentionPeriods.shareLinkDays;

  let instead: ReactNode = null;
  if (!consented) {
    instead = (
      <p className="leading-relaxed">
        Private family share links are off. Turn them on under{" "}
        <TextLink href="/settings/consent">Privacy and sharing</TextLink> first.
      </p>
    );
  } else if (!approved()) {
    instead = (
      <p className="leading-relaxed">
        You can share this book once you’ve approved it. <TextLink href={`/books/${encodeURIComponent(bookId)}/preview`}>See its print checks</TextLink>
      </p>
    );
  } else if (check === null) {
    instead = <GrownUpPinGate status={pin} next={here} purpose="make a link" lasts="We ask for it again for each link." error={query.pinError} id="share-pin" />;
  } else if (!check.cleared) {
    instead = <NotYet check={check} />;
  }

  return (
    <main className="mx-auto flex max-w-5xl flex-col gap-6 px-4 py-8 text-ink sm:px-8">
      <BackLink href="/family">Back to your bookshelf</BackLink>
      <PageHero scene="share" title="Share with family">
        {book.title ? <p className="font-strong">{book.title}</p> : null}
        <p>
          Grandparents, aunts, uncles, a favorite cousin: send the people you trust a private link to read this book on their own
          screen. You decide who to send it to, it stops working by itself, and you can turn it off at any time.
        </p>
      </PageHero>
      {demoNotice ? <AiDemoNotice /> : null}
      {query.off ? <FlashToast topic="off" message="That link is off. It doesn’t work any more." /> : null}
      {query.offError ? (
        <FlashToast topic="offError" tone="error" message="We couldn’t turn that link off. Please try again." />
      ) : null}

      <ShareLinkList title="Links to this book" links={links.map((link) => ({ ...link, bookId }))} />

      {instead === null ? <NotedPictures pictures={notedPictures} next="make a link" /> : null}

      <Card aria-labelledby="new-link-h" gap={4}>
        <h2 id="new-link-h" className="text-[22px] font-semibold">
          Make a new link
        </h2>
        <p className="leading-relaxed text-ink-muted">
          Anyone with the link can look at this book, and only this book, for {days} days. They see its pages and your children’s nicknames. They can’t change, print or comment on
          anything. We take out personal details such as addresses, and never show author photos.
        </p>
        <ShareLinkCreator
          bookId={bookId}
          canCreate={instead === null}
          shownNotedPictures={notedPictures.flatMap((p) => (p.imageUrl === null ? [] : [p.assetId]))}
          days={days}
        >
          {instead}
        </ShareLinkCreator>
      </Card>
    </main>
  );
}

/** Why a book can't be shared yet: where personal details were found, and otherwise only that it is being checked. */
function NotYet({ check }: { readonly check: ReleaseCheck }) {
  const pages = [...new Set(check.personalInfo.flatMap((spot) => (spot.pagePosition === null ? [] : [spot.pagePosition + 1])))].sort((a, b) => a - b);
  return (
    <Notice tone="warning" as="div" className="flex flex-col gap-2">
      {check.personalInfo.length > 0 ? (
        <p>
          The words may hold a personal detail, such as an address, a school or a full name{pages.length > 0 ? ` (page ${pages.join(", ")})` : ""}. Our team checks these before a book
          can be shared, even one you kept for your printed copy.
        </p>
      ) : null}
      {check.changesRequested.length > 0 ? <p>Our team asked for a change in this book. Have a look at its print checks.</p> : null}
      {check.otherReview ? <p>Part of this book is being checked by our team. You can share it once that’s done.</p> : null}
    </Notice>
  );
}
