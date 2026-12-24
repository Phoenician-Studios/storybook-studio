/** The tick on a picked tile: shape as well as colour. The button's `aria-pressed` says it to assistive technology. */
export function PickedMark({ on, className = "" }: { on: boolean; className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={`grid h-8 w-8 place-items-center rounded-full border-2 border-white bg-teal text-white shadow-md motion-safe:transition-[scale,opacity] motion-safe:duration-300 motion-safe:ease-[cubic-bezier(.34,1.7,.5,1)] ${on ? "scale-100 opacity-100" : "scale-0 opacity-0"} ${className}`}
    >
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round">
        <path d="M5 12l5 5 9-10" />
      </svg>
    </span>
  );
}
