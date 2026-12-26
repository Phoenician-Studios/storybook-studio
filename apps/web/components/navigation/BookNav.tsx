"use client";

import { usePathname } from "next/navigation";
import { NavIcon, type NavIconName } from "./icons";
import { SaveFirstLink } from "./SaveFirstLink";

// The menu inside a book (SS-243): every part of it one tap away, on every
// book screen. It knows the book only from the address and loads nothing, so
// it shows at once with the loading screen (docs/page-speed.md); each page
// checks who may open it.

export type BookViewer = "child" | "parent";

interface BookPart {
  readonly icon: NavIconName;
  readonly label: string;
  /** Where the link goes, below the book's address. */
  readonly to: string;
  /** The first part of the addresses that belong to it. */
  readonly screens: readonly string[];
}

const plan: BookPart = { icon: "plan", label: "Plan", to: "plan", screens: ["plan"] };
const pages: BookPart = { icon: "pages", label: "Pages", to: "pages/1", screens: ["pages"] };
const cover: BookPart = { icon: "cover", label: "Cover", to: "cover", screens: ["cover"] };

/** A child gets the parts they make; the approval checks and the people are the parent's. */
const partsFor: Readonly<Record<BookViewer, readonly BookPart[]>> = {
  child: [plan, pages, cover, { icon: "preview", label: "See it", to: "flipbook", screens: ["flipbook", "read"] }],
  parent: [
    plan,
    pages,
    cover,
    { icon: "preview", label: "Preview", to: "flipbook", screens: ["flipbook", "read"] },
    { icon: "checks", label: "Checks", to: "preview", screens: ["preview", "share"] },
    { icon: "children", label: "People", to: "people", screens: ["people"] },
  ],
};

const looks = {
  parent: {
    list: "mx-auto grid w-full max-w-6xl grid-cols-6 px-1 sm:flex sm:gap-1 sm:px-8",
    link: "flex min-h-14 flex-col items-center justify-center gap-0.5 border-b-3 px-0.5 text-xs font-strong transition-colors duration-150 motion-reduce:transition-none focus-visible:outline-3 focus-visible:-outline-offset-3 focus-visible:outline-ink sm:min-h-12 sm:flex-row sm:gap-2 sm:px-3.5 sm:text-base",
    current: "border-teal text-teal-dark",
    idle: "border-transparent text-ink hover:bg-paper hover:text-teal-dark",
  },
  child: {
    list: "grid flex-1 grid-cols-4 gap-1 sm:flex sm:flex-none sm:gap-2",
    link: "flex min-h-14 flex-col items-center justify-center rounded-2xl border-2 px-0.5 text-[15px] leading-tight font-bold transition-colors duration-150 motion-reduce:transition-none focus-visible:outline-4 focus-visible:outline-offset-3 focus-visible:outline-marigold sm:flex-row sm:gap-2 sm:px-4 sm:text-lg",
    current: "border-teal bg-teal-soft text-teal-dark",
    idle: "border-sand bg-white text-ink hover:bg-teal-soft active:bg-teal-soft",
  },
} as const;

/** The book and the screen an address is in, or null outside a book. */
export function bookScreenOf(pathname: string): { readonly base: string; readonly screen: string; readonly path: string } | null {
  const match = /^(\/books\/[^/]+)\/(([^/]+).*)$/.exec(pathname);
  if (!match) return null;
  const [, base = "", path = "", screen = ""] = match;
  return { base, path, screen };
}

export function BookNav({ viewer }: { readonly viewer: BookViewer }) {
  const at = bookScreenOf(usePathname() ?? "");
  if (!at) return null;
  const look = looks[viewer];
  const nav = (
    <nav aria-label="This book" className="flex min-w-0 flex-1">
      <ul className={look.list}>
        {partsFor[viewer].map(({ icon, label, to, screens }) => {
          const current = screens.includes(at.screen);
          return (
            <li key={to} className="min-w-0">
              <SaveFirstLink
                href={`${at.base}/${to}`}
                aria-current={at.path === to ? "page" : current ? "true" : undefined}
                className={`${look.link} ${current ? look.current : look.idle}`}
              >
                <NavIcon name={icon} size={viewer === "child" ? 24 : 20} />
                {label}
              </SaveFirstLink>
            </li>
          );
        })}
      </ul>
    </nav>
  );
  return viewer === "parent" ? <div className="flex border-b border-line bg-white font-sans">{nav}</div> : nav;
}
