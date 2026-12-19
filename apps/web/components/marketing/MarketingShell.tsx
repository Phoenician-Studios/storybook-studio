import Link from "next/link";
import type { ReactNode } from "react";
import { textLinkClass } from "@/components/ui/TextLink";

// The frame of a marketing page (SS-45, design B): the wordmark, an ink
// hairline and the footer with the privacy notice link. The landing page runs
// under the Turnstile policy and the other pages under the strict one, so
// moving between them is a full page load: CspBoundary (root layout) reloads
// after a next/link navigation (docs/network-audit.md). "Storybook Studio" is
// a working name (SS-47).

export const wrapClass = "mx-auto w-full max-w-[1280px] px-5 md:px-20";

/** Body links on the marketing pages: the shared text link, always underlined so it doesn't rely on colour. */
export const marketingLinkClass = `${textLinkClass} underline`;

export function Wordmark() {
  return (
    <Link
      href="/"
      className="inline-flex min-h-control items-center rounded-sm font-display text-[21px] text-ink focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-focus md:text-2xl"
    >
      Storybook Studio
    </Link>
  );
}

export function MarketingFooter() {
  return (
    <footer className={wrapClass}>
      <div className="flex flex-col items-start gap-x-8 gap-y-3 border-t border-ink pt-8 pb-10 text-sm text-ink-muted md:flex-row md:flex-wrap md:items-center md:justify-between">
        <span className="font-display text-xl text-ink">Storybook Studio</span>
        <span>Written and illustrated by children. Approved by parents. Printed and shipped by us.</span>
        <a href="/privacy" className={`inline-flex min-h-control items-center ${marketingLinkClass}`}>
          Privacy notice
        </a>
      </div>
    </footer>
  );
}

/** A small marketing page (the waitlist's confirm and leave pages): wordmark, one column, footer. */
export function MarketingShell({ children }: { readonly children: ReactNode }) {
  return (
    <div className="flex min-h-screen flex-col text-[17px] leading-relaxed">
      <header className="border-b border-ink">
        <div className={`${wrapClass} flex min-h-16 items-center md:min-h-[72px]`}>
          <Wordmark />
        </div>
      </header>
      <main className={`${wrapClass} flex-1 py-14 md:py-22`}>
        <div className="mx-auto flex max-w-xl flex-col">{children}</div>
      </main>
      <MarketingFooter />
    </div>
  );
}

/** The ink-bordered card of design B's waitlist states. */
export const stateCardClass = "flex flex-col gap-5 rounded-card border-card border-ink bg-white p-5 md:p-7";

export const eyebrowClass = "text-[13px] font-strong tracking-[0.12em] text-ink-muted uppercase";
