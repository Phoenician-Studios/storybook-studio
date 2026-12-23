import type { ReactNode } from "react";
import { TextLink } from "./TextLink";

/** The way back at the top of a page (SS-216): an arrow and where it goes, never just "Back". */
export function BackLink({ href, children }: { readonly href: string; readonly children: ReactNode }) {
  return (
    <TextLink href={href} className="group inline-flex min-h-control items-center gap-1.5 self-start">
      <svg
        width="18"
        height="18"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.4"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
        className="transition-transform duration-150 group-hover:-translate-x-0.5 motion-reduce:transition-none"
      >
        <path d="M15 5l-7 7 7 7" />
      </svg>
      {children}
    </TextLink>
  );
}
