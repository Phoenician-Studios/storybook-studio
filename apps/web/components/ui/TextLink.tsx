import Link from "next/link";
import type { ComponentProps } from "react";

// A text link (SS-186): the lightest action on a grown-up screen, for going
// somewhere else or for a minor choice next to a button.

/** For a plain `<a>` (a download, an in-page anchor) that should look the same. */
export const textLinkClass =
  "rounded-sm font-strong text-teal underline-offset-4 transition-[color,background-color,border-color] duration-150 hover:text-teal-dark hover:underline motion-reduce:transition-none focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-focus";

export function TextLink({ className, ...link }: ComponentProps<typeof Link>) {
  return <Link className={className ? `${textLinkClass} ${className}` : textLinkClass} {...link} />;
}
