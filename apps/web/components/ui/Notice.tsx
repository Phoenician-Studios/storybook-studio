import type { HTMLAttributes } from "react";

// A short message in its own box (SS-186, docs/skins.md): what just happened
// (`neutral`), something worth knowing (`info`), something to look at before
// going on (`warning`), or something that failed or will be deleted
// (`danger`). The tone is never carried by colour alone: the words say it.
// Text on every ground is ink, 9:1 or more (app/semanticColours.test.ts).

export type NoticeTone = "neutral" | "info" | "warning" | "danger";

const tones: Readonly<Record<NoticeTone, string>> = {
  neutral: "border-line bg-white",
  info: "border-transparent bg-teal-soft",
  warning: "border-transparent bg-warning-soft",
  danger: "border-transparent bg-danger-soft",
};

interface NoticeProps extends HTMLAttributes<HTMLElement> {
  readonly tone?: NoticeTone;
  /** `p` for one sentence; `div` or `li` when it holds a list, a form or several paragraphs. */
  readonly as?: "p" | "div" | "li";
  /** Label weight, for a one-line confirmation. */
  readonly strong?: boolean;
}

export function Notice({ tone = "neutral", as: Tag = "p", strong = false, className, ...rest }: NoticeProps) {
  const classes = `rounded-card border-card p-4 leading-relaxed text-ink ${tones[tone]}${strong ? " font-strong" : ""}`;
  return <Tag className={className ? `${classes} ${className}` : classes} {...rest} />;
}
