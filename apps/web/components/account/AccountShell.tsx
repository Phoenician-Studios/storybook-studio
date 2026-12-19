import Link from "next/link";
import type { ReactNode } from "react";
import { Notice } from "@/components/ui/Notice";

// Page frame for the parent account screens, after the mockup: a white header
// with the wordmark and a "secure set-up" note, on the grown-up skin’s white ground (SS-185).

export function AccountShell({ children }: { readonly children: ReactNode }) {
  return (
    <div className="min-h-screen bg-ground text-ink">
      <header className="border-b border-line bg-white">
        <div className="mx-auto flex max-w-[1160px] flex-wrap items-center gap-x-6 gap-y-3 px-4 py-3.5 sm:px-8">
          <Link href="/" className="mr-auto flex items-center gap-2.5 text-xl font-semibold text-ink no-underline">
            <svg width="32" height="32" viewBox="0 0 36 36" aria-hidden="true">
              <rect x="3" y="6" width="30" height="24" rx="5" className="fill-teal" />
              <path d="M18 9v19M7 11c4-1 8 0 11 2 3-2 7-3 11-2" className="stroke-paper" strokeWidth="2.2" fill="none" strokeLinecap="round" />
              <circle cx="27" cy="7" r="4" className="fill-marigold" />
            </svg>
            Storybook Studio
          </Link>
          <span className="flex items-center gap-1.5 text-sm text-ink-muted">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true" className="text-teal">
              <rect x="5" y="10" width="14" height="10" rx="2" />
              <path d="M8 10V7a4 4 0 018 0v3" />
            </svg>
            Secure set-up
          </span>
        </div>
      </header>
      <main className="mx-auto flex max-w-[1160px] flex-wrap items-start gap-8 px-4 pt-9 pb-14 sm:px-8">{children}</main>
    </div>
  );
}

export function Unavailable() {
  return (
    <Notice role="status">
      Sign-up and sign-in aren’t available right now. Please try again later.
    </Notice>
  );
}
