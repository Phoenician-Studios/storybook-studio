"use client";

import { useActionState, useState, useSyncExternalStore, type ReactNode } from "react";
import { Button } from "@/components/ui/Button";
import { Notice } from "@/components/ui/Notice";
import { createShareLinkAction } from "@/lib/share/actions";
import { toastsForThisPage } from "@/lib/toast";
import { shareDate, type ShareLinkProblem } from "@/lib/share/types";

// "Make a new link" on a book's share page (SS-103). The link comes back in
// the server action's result and lives only in this component: it is shown
// once, because we keep only a scrambled form of it. Making one closes the
// grown-up PIN gate, so the page behind this shows the PIN step again while
// the new link stays on screen.

export const shareProblems: Readonly<Record<ShareLinkProblem, string>> = {
  pin: "Enter your grown-up PIN again to make a link.",
  consent: "Turn on private family share links in Settings first.",
  own_work: "Tick the box about characters and brands first.",
  pictures: "Our safety check noticed something in a picture you haven’t been shown yet. Reload the page, look at the pictures, then try again.",
  limit: "This book already has the most links it can have. Turn one off first.",
  unavailable: "This book can’t be shared right now. It needs to be approved, with nothing waiting to be looked at.",
  failed: "Something went wrong. Try again.",
};

interface ShareLinkCreatorProps {
  readonly bookId: string;
  /** The PIN is open and the book may be shared. The server checks all of it again. */
  readonly canCreate: boolean;
  /** The noted pictures (SS-205) this page shows the parent. */
  readonly shownNotedPictures: readonly string[];
  readonly days: number;
  /** Shown instead of the form while a link can't be made: the PIN step, or why not. */
  readonly children: ReactNode;
}

export function ShareLinkCreator({ bookId, canCreate, shownNotedPictures, days, children }: ShareLinkCreatorProps) {
  const [state, action, pending] = useActionState(createShareLinkAction, { kind: "idle" });
  const [doneWith, setDoneWith] = useState<string | null>(null);

  if (state.kind === "made" && state.path !== doneWith) {
    return <NewLink path={state.path} expiresOn={state.expiresOn} onDone={() => setDoneWith(state.path)} />;
  }
  return (
    <>
      <p role="alert" aria-live="assertive" className="font-strong text-error empty:hidden">
        {state.kind === "problem" ? shareProblems[state.reason] : ""}
      </p>
      {canCreate ? (
        <form action={action} className="flex flex-col gap-4">
          <input type="hidden" name="bookId" value={bookId} />
          {shownNotedPictures.map((id) => (
            <input key={id} type="hidden" name="notedPicture" value={id} />
          ))}
          <label className="flex items-start gap-3 leading-relaxed">
            <input type="checkbox" name="ownWork" value="yes" required className="mt-1 size-5 shrink-0 accent-teal" />
            This book has no characters, logos or artwork from TV, films, games, books or brands.
          </label>
          <Button type="submit" disabled={pending} className="self-start">
            {pending ? "Making the link…" : `Make a link for ${days} days`}
          </Button>
        </form>
      ) : (
        children
      )}
    </>
  );
}

const noSubscription = () => () => undefined;

function NewLink({ path, expiresOn, onDone }: { readonly path: string; readonly expiresOn: string; readonly onDone: () => void }) {
  // The address people open: this site's own origin, known only in the browser.
  const origin = useSyncExternalStore(
    noSubscription,
    () => window.location.origin,
    () => "",
  );
  const link = `${origin}${path}`;
  const copy = () => {
    const toasts = toastsForThisPage();
    return navigator.clipboard.writeText(link).then(
      () => toasts.show({ topic: "copy-link", message: "Copied." }),
      () => toasts.show({ topic: "copy-link", tone: "error", message: "Couldn’t copy. Select the link and copy it yourself." }),
    );
  };
  return (
    <div className="flex flex-col gap-3">
      <Notice tone="info" role="status">
        Your link is ready. Copy it now: we can’t show it again. It works until {shareDate(new Date(expiresOn))}.
      </Notice>
      <label className="flex flex-col gap-1.5 font-strong">
        Link to send
        <input
          readOnly
          value={link}
          onFocus={(event) => event.currentTarget.select()}
          className="min-h-control rounded-field border border-field bg-white px-3 font-normal text-ink focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-focus"
        />
      </label>
      <p className="text-sm text-ink-muted">Anyone who has this link can see the book, so send it only to people you trust.</p>
      <div className="flex flex-wrap items-center gap-3">
        <Button type="button" onClick={() => void copy()}>
          Copy link
        </Button>
        <Button type="button" variant="quiet" onClick={onDone}>
          Done
        </Button>
      </div>
    </div>
  );
}
