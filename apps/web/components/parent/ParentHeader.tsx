import Link from "next/link";
import { SignOutButton } from "@/components/account/SignOutButton";
import { BrandLogo } from "@/components/brand/BrandLogo";
import { buttonClass } from "@/components/ui/Button";
import { ParentNav } from "./ParentNav";

const frame = "border-b border-line bg-white font-sans text-ink";

// The app's menu on every screen a parent sees (SS-216, SS-243), after the
// Family bookshelf and Settings mockup boards. It loads no family data.
//
// On a parent page it stays in reach while scrolling: all of it on a wide
// screen, and on a phone or tablet only the row of sections (the logo's 3.5rem row
// scrolls away). `inBook` is the planner, editor and viewer, where the book
// needs the room: it scrolls away, and a phone shows only the sections.
export function ParentHeader({ inBook = false }: { readonly inBook?: boolean }) {
  return (
    <header data-app-header={inBook ? "in-book" : "sticky"} className={inBook ? frame : `${frame} sticky -top-14 z-40 lg:top-0`}>
      <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-x-6 px-2 sm:px-8 lg:min-h-16 lg:flex-nowrap">
        <div className={`h-14 flex-1 items-center px-2 sm:px-0 lg:flex lg:flex-none ${inBook ? "hidden" : "flex"}`}>
          <Link
            href="/family"
            className="flex min-h-control items-center rounded-sm focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-focus"
          >
            <BrandLogo />
          </Link>
        </div>
        <div className="order-last w-full lg:order-none lg:w-auto lg:flex-1">
          <ParentNav />
        </div>
        <div className={inBook ? "max-lg:hidden" : undefined}>
          <SignOutButton className={buttonClass("quiet")} reserveErrorSpace={false} />
        </div>
      </div>
    </header>
  );
}
