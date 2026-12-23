import type { ReactNode } from "react";
import { BrandLogo } from "@/components/brand/BrandLogo";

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
        <div className="mx-auto flex max-w-3xl items-center px-4 py-3.5 sm:px-8">
          <BrandLogo />
        </div>
      </header>
      <main className="mx-auto flex max-w-3xl flex-col items-start gap-5 px-4 py-8 sm:px-8">{children}</main>
    </div>
  );
}
