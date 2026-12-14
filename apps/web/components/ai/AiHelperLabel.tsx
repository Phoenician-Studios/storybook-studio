import type { AiLabelView } from "./types";

/**
 * The "AI helper" label (SS-86, Interim legal positions SS-117): the same
 * sparkle, violet and words on every AI output, in the editor, the preview,
 * the flipbook and print. Icon plus text, never color alone; screen readers
 * hear the kid text too. `kid` also shows the kid text, for screens a child
 * reads. Never put it on the child's own work.
 */
export function AiHelperLabel({ label, kid = false, className = "" }: { label: AiLabelView; kid?: boolean; className?: string }) {
  return (
    <span data-testid="ai-helper-label" className={`inline-flex flex-col items-start gap-0.5 ${className}`}>
      <span className="inline-flex items-center gap-1.5 rounded-full bg-ai-soft px-3 py-1.5 text-[14px] font-bold text-ai">
        <SparkleIcon />
        <span>{label.text}</span>
        {kid ? null : <span className="sr-only">: {label.kidText}</span>}
      </span>
      {kid ? <span className="rounded-full bg-white/90 px-2 text-[15px] font-bold text-ink">{label.kidText}</span> : null}
    </span>
  );
}

export function SparkleIcon({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden="true">
      <path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z" />
    </svg>
  );
}
