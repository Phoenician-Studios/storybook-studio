import Link from "next/link";
import { SignOutButton } from "@/components/account/SignOutButton";
import { buttonClass } from "@/components/ui/Button";
import { ParentNav } from "./ParentNav";

// The header of every parent page (SS-216), after the Family bookshelf and
// Settings mockup boards. It loads no family data. "Kid mode" goes to the
// bookshelf's own kid mode card, which checks consent and the grown-up PIN
// before it offers to start; on a phone only that card is shown, to keep the header short.
export function ParentHeader() {
  return (
    <header className="border-b border-line bg-white">
      <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-x-6 gap-y-2 px-4 py-3 sm:px-8">
        <Link
          href="/family"
          className="flex items-center gap-2.5 rounded-sm font-display text-xl text-ink sm:text-2xl no-underline focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-focus"
        >
          <svg width="32" height="32" viewBox="0 0 36 36" aria-hidden="true">
            <rect x="3" y="6" width="30" height="24" rx="5" className="fill-teal" />
            <path d="M18 9v19M7 11c4-1 8 0 11 2 3-2 7-3 11-2" className="stroke-paper" strokeWidth="2.2" fill="none" strokeLinecap="round" />
            <circle cx="27" cy="7" r="4" className="fill-marigold" />
          </svg>
          Storybook Studio
        </Link>
        <div className="order-last w-full md:order-none md:w-auto">
          <ParentNav />
        </div>
        <div className="ml-auto flex items-center gap-2">
          <Link href="/family#kid-mode" className={buttonClass("secondary", "max-sm:hidden")}>
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
              <rect x="5" y="3" width="14" height="18" rx="2" />
              <path d="M11 18h2" />
            </svg>
            Kid mode
          </Link>
          <SignOutButton className={buttonClass("quiet")} reserveErrorSpace={false} />
        </div>
      </div>
    </header>
  );
}
