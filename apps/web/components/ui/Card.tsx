import type { HTMLAttributes } from "react";

// The shared card (SS-186, docs/skins.md): a white panel with the skin's
// corner radius and border width and a `line` border. No coloured outlines;
// what a card is about is said by its heading, not its border.

const paddings = { sm: "p-4", md: "p-5", lg: "p-6" } as const;
const gaps = { 1: "gap-1", 2: "gap-2", 3: "gap-3", 4: "gap-4" } as const;

interface CardProps extends HTMLAttributes<HTMLElement> {
  /** `section` needs a name: pass `aria-labelledby` or `aria-label`. */
  readonly as?: "section" | "div" | "li";
  readonly padding?: keyof typeof paddings;
  /** Space between the card's children, in Tailwind's scale. */
  readonly gap?: keyof typeof gaps;
}

export function Card({ as: Tag = "section", padding = "lg", gap = 3, className, ...rest }: CardProps) {
  const classes = `flex flex-col ${gaps[gap]} rounded-card border-card border-line bg-white ${paddings[padding]}`;
  return <Tag className={className ? `${classes} ${className}` : classes} {...rest} />;
}
