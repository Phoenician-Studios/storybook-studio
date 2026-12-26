"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { NavIcon, type NavIconName } from "@/components/navigation/icons";
import { SaveFirstLink } from "@/components/navigation/SaveFirstLink";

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

const sections: readonly { readonly id: Section | "kid-mode"; readonly icon: NavIconName; readonly href: string; readonly label: string }[] = [
  { id: "bookshelf", icon: "bookshelf", href: "/family", label: "Bookshelf" },
  { id: "children", icon: "children", href: "/family/children", label: "Children" },
  { id: "settings", icon: "settings", href: "/settings/privacy", label: "Settings" },
  // The bookshelf's own kid mode card, which checks consent and the grown-up PIN before it offers to start.
  { id: "kid-mode", icon: "kidMode", href: "/family#kid-mode", label: "Kid mode" },
];

// On a phone or a tablet held upright (SS-243): four equal columns, the icon over the word.
const sectionLayout = "max-lg:min-h-14 max-lg:flex-col max-lg:justify-center max-lg:gap-0.5 max-lg:px-0.5 max-lg:text-[13px] lg:gap-2";
/** Kid mode hands the device over rather than opening a section, so on a wide screen it stands apart. */
const kidModeLayout = "lg:ml-auto lg:border-card lg:border-ink";

/** `page` on the link to this very page, `true` on the section a page below it belongs to. */
const currentFor = (href: string, pathname: string, active: boolean) => (href === pathname ? "page" : active ? "true" : undefined);

export function ParentNav() {
  const pathname = usePathname() ?? "";
  const current = sectionOf(pathname);
  return (
    <nav aria-label="Parent" className="grid grid-cols-4 gap-1 py-1 lg:flex">
      {sections.map(({ id, icon, href, label }) => (
        <SaveFirstLink
          key={id}
          href={href}
          aria-current={currentFor(href, pathname, id === current)}
          className={`${id === current ? activeClass : idleClass} ${sectionLayout} ${id === "kid-mode" ? kidModeLayout : ""}`}
        >
          <NavIcon name={icon} />
          {label}
        </SaveFirstLink>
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
