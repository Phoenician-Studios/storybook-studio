import type { AnchorHTMLAttributes, ButtonHTMLAttributes } from "react";

// The shared button (SS-186, docs/skins.md). Its weight ranks the action:
// one filled `primary` per section, outlined `secondary` for the others,
// `quiet` for minor ones, and `danger` for an action that deletes or
// withdraws something. It reads the skin variables (height, corners, border
// width, label weight, focus colour), so it takes the look of the route group
// it is shown in and never forks per skin.

export type ButtonVariant = "primary" | "secondary" | "quiet" | "danger";

// The transition names its properties so the focus outline appears at once.
const base =
  "inline-flex min-h-control items-center justify-center gap-2 rounded-control font-strong transition-[color,background-color,border-color,box-shadow,translate] duration-150 not-disabled:active:translate-y-px motion-reduce:transition-none focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-focus disabled:opacity-60";

const variants: Readonly<Record<ButtonVariant, string>> = {
  primary: "bg-teal px-5 text-white not-disabled:hover:bg-teal-dark not-disabled:hover:shadow-md",
  secondary: "border-card border-ink bg-white px-5 text-ink not-disabled:hover:border-teal-dark not-disabled:hover:bg-teal-soft not-disabled:hover:text-teal-dark",
  quiet: "px-3 text-teal not-disabled:hover:bg-teal-soft",
  danger: "bg-danger px-5 text-white not-disabled:hover:bg-danger-dark not-disabled:hover:shadow-md",
};

/** The classes of a button of this variant, for the rare control that can't be a `Button` or `ButtonLink`. */
export function buttonClass(variant: ButtonVariant = "primary", className = ""): string {
  return `${base} ${variants[variant]} ${className}`.trim();
}

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  /** Required, so a form's submit button is never left to the HTML default by accident. */
  readonly type: "submit" | "button" | "reset";
  readonly variant?: ButtonVariant;
}

export function Button({ variant = "primary", className, type, ...button }: ButtonProps) {
  return <button type={type} className={buttonClass(variant, className)} {...button} />;
}

interface ButtonLinkProps extends AnchorHTMLAttributes<HTMLAnchorElement> {
  readonly href: string;
  readonly variant?: ButtonVariant;
}

/** A link that looks like a button, for a download or another full page load. It stays a real link. */
export function ButtonLink({ variant = "primary", className, ...anchor }: ButtonLinkProps) {
  return <a className={buttonClass(variant, className)} {...anchor} />;
}
