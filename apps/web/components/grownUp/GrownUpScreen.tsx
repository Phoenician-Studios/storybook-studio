import type { ReactNode } from "react";

// A parent-facing screen inside the kids route group (SS-187, docs/skins.md):
// the device handoff and the grown-up PIN that leaves kid mode. `data-skin`
// gives this subtree the grown-up skin's variables and white ground while the
// group's layout, and every screen a child reads, keep the kid look. The
// change of look is what tells both of them the device has changed hands.
// The header is the wordmark only: no links out of kid mode.

/**
 * For a control on one of these screens that a child may need to tap (the way
 * back from a mistaken "I'm a grown-up"): the secondary button's look, at the
 * kid target size of 48 px instead of the grown-up control height.
 */
export const childReachableClass =
  "inline-flex min-h-12 min-w-12 items-center justify-center rounded-control border-card border-ink bg-white px-5 font-strong text-ink hover:bg-paper focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-focus";

export function GrownUpScreen({ children }: { readonly children: ReactNode }) {
  return (
    <div data-skin="grown-up" className="font-sans">
      <header className="border-b border-line bg-white">
        <div className="mx-auto flex max-w-3xl items-center gap-2.5 px-4 py-3.5 text-xl font-semibold text-ink sm:px-8">
          <svg width="32" height="32" viewBox="0 0 36 36" aria-hidden="true">
            <rect x="3" y="6" width="30" height="24" rx="5" className="fill-teal" />
            <path d="M18 9v19M7 11c4-1 8 0 11 2 3-2 7-3 11-2" className="stroke-paper" strokeWidth="2.2" fill="none" strokeLinecap="round" />
            <circle cx="27" cy="7" r="4" className="fill-marigold" />
          </svg>
          Storybook Studio
        </div>
      </header>
      <main className="mx-auto flex max-w-3xl flex-col items-start gap-5 px-4 py-8 sm:px-8">{children}</main>
    </div>
  );
}
