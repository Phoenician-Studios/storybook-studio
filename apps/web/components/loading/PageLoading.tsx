import type { ReactNode } from "react";
import { GrownUpScreen } from "@/components/grownUp/GrownUpScreen";

// What a screen shows from the tap until its page arrives (SS-236,
// docs/page-speed.md). Each route's loading.tsx re-exports one of these. They
// load nothing and know nothing about the family: the same shapes for
// everyone, before the page has checked who is asking. `data-page-loading` is
// how the E2E tests know the page itself isn't there yet (e2e/helpers.ts).

const block = "animate-pulse rounded-card motion-reduce:animate-none";

/** The words for assistive technology; the shapes around them are hidden from it. */
function LoadingWords() {
  return (
    <p role="status" data-page-loading="" className="sr-only">
      Loading…
    </p>
  );
}

function Blocks({ ground }: { readonly ground: string }) {
  return (
    <div aria-hidden="true" className="flex w-full flex-col gap-6">
      <div className={`${block} h-44 ${ground}`} />
      <div className={`${block} h-28 border-card border-line bg-white`} />
      <div className={`${block} h-28 border-card border-line bg-white`} />
    </div>
  );
}

/** A parent page: its banner and two cards, under the parent header. */
export function ParentPageLoading() {
  return (
    <main className="mx-auto flex max-w-6xl flex-col px-4 py-8 sm:px-8">
      <LoadingWords />
      <Blocks ground="bg-marigold-soft" />
    </main>
  );
}

/** A settings page, beside the settings menu. */
export function SettingsPageLoading() {
  return (
    <main className="flex max-w-3xl flex-col pt-6 pb-10 md:pt-0">
      <LoadingWords />
      <Blocks ground="bg-teal-soft" />
    </main>
  );
}

/** A staff page. */
export function StaffPageLoading() {
  return (
    <main className="mx-auto flex max-w-4xl flex-col p-8">
      <LoadingWords />
      <Blocks ground="bg-line" />
    </main>
  );
}

/** A grown-up's screen inside the kids group: the look has changed hands before the page arrives. */
export function GrownUpScreenLoading() {
  return (
    <GrownUpScreen>
      <LoadingWords />
      <Blocks ground="bg-line" />
    </GrownUpScreen>
  );
}

function KidFrame({ children }: { readonly children: ReactNode }) {
  return <main className="flex min-h-screen flex-col items-center justify-center gap-5 bg-paper-kid p-6 font-body text-ink">{children}</main>;
}

/** A child's or a book's screen: an open book and a short line, so it doesn't rely on reading. */
export function BookLoading() {
  return (
    <KidFrame>
      <svg
        width="112"
        height="84"
        viewBox="0 0 112 84"
        aria-hidden="true"
        className="animate-pulse stroke-ink motion-reduce:animate-none"
        strokeWidth="4"
        strokeLinejoin="round"
        strokeLinecap="round"
      >
        <path d="M56 16C44 6 24 6 8 12v58c16-6 36-6 48 4z" className="fill-white" />
        <path d="M56 16c12-10 32-10 48-4v58c-16-6-36-6-48 4z" className="fill-marigold-soft" />
        <path d="M20 28c8-2 16-2 24 2M20 42c8-2 16-2 24 2M68 30c8-4 16-4 24-2M68 44c8-4 16-4 24-2" fill="none" />
      </svg>
      <p role="status" data-page-loading="" className="text-2xl font-bold">
        Opening…
      </p>
    </KidFrame>
  );
}
