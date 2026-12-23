"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

// The parent area's main sections and the settings menu (SS-216). Client
// components only to mark the section the parent is in.

const linkBase =
  "inline-flex min-h-control items-center rounded-control px-3.5 text-ink transition-[color,background-color,border-color] duration-150 motion-reduce:transition-none focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-focus";
const activeClass = `${linkBase} bg-teal-soft font-strong text-teal-dark`;
const idleClass = `${linkBase} hover:bg-paper hover:text-teal-dark`;

type Section = "bookshelf" | "children" | "settings";

/** The section a parent page belongs to: a book's pages are part of the bookshelf. */
export function sectionOf(pathname: string): Section | null {
  if (pathname.startsWith("/family/children")) return "children";
  if (pathname === "/family" || pathname.startsWith("/books/")) return "bookshelf";
  if (pathname.startsWith("/settings/")) return "settings";
  return null;
}

const sections: readonly { readonly id: Section; readonly href: string; readonly label: string }[] = [
  { id: "bookshelf", href: "/family", label: "Bookshelf" },
  { id: "children", href: "/family/children", label: "Children" },
  { id: "settings", href: "/settings/privacy", label: "Settings" },
];

/** `page` on the link to this very page, `true` on the section a page below it belongs to. */
const currentFor = (href: string, pathname: string, active: boolean) => (href === pathname ? "page" : active ? "true" : undefined);

export function ParentNav() {
  const pathname = usePathname() ?? "";
  const current = sectionOf(pathname);
  return (
    <nav aria-label="Parent" className="flex flex-wrap gap-1">
      {sections.map(({ id, href, label }) => (
        <Link key={id} href={href} aria-current={currentFor(href, pathname, id === current)} className={id === current ? activeClass : idleClass}>
          {label}
        </Link>
      ))}
    </nav>
  );
}

const settings = [
  { href: "/settings/privacy", label: "Your children’s data" },
  { href: "/settings/consent", label: "Your consent record" },
  { href: "/settings/grown-up-pin", label: "Your grown-up PIN" },
] as const;

export function SettingsNav() {
  const pathname = usePathname() ?? "";
  return (
    <nav aria-label="Settings sections" className="flex flex-wrap gap-1 md:w-56 md:flex-none md:flex-col">
      {settings.map(({ href, label }) => (
        <Link key={href} href={href} aria-current={href === pathname ? "page" : undefined} className={href === pathname ? activeClass : idleClass}>
          {label}
        </Link>
      ))}
    </nav>
  );
}
