import type { ReactNode } from "react";

interface Props {
  readonly type: "radio" | "checkbox";
  readonly name: string;
  readonly value: string;
  readonly defaultChecked: boolean;
  readonly className?: string;
  readonly children: ReactNode;
}

/**
 * A radio button or checkbox drawn as a tile with a picture (SS-231). It is
 * still the real control, so the keyboard, screen readers and the form work as
 * before; the tick says "picked" by shape, not colour alone.
 */
export function PickTile({ className = "", children, ...input }: Props) {
  return (
    <label
      className={`group relative flex cursor-pointer rounded-card border-2 border-line bg-white transition-[background-color,border-color,box-shadow] duration-150 hover:border-teal hover:shadow-md has-checked:border-teal has-checked:bg-teal-soft has-focus-visible:outline-3 has-focus-visible:outline-offset-2 has-focus-visible:outline-focus motion-reduce:transition-none ${className}`}
    >
      <input {...input} className="sr-only" />
      {children}
      <span
        aria-hidden="true"
        className="absolute -top-2 -right-2 grid h-7 w-7 scale-0 place-items-center rounded-full border-2 border-white bg-teal text-white shadow-sm transition-[scale] duration-200 group-has-checked:scale-100 motion-reduce:transition-none"
      >
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round">
          <path d="M5 12l5 5 9-10" />
        </svg>
      </span>
    </label>
  );
}
