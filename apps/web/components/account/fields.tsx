import type { InputHTMLAttributes } from "react";

// Labelled form field and buttons for the parent account screens. Parent
// density from the mockup foundations: 44–48 px targets, 16–17 px text.

interface FieldProps extends InputHTMLAttributes<HTMLInputElement> {
  readonly label: string;
  readonly hint?: string;
}

export function Field({ label, hint, id, ...input }: FieldProps) {
  const hintId = hint ? `${id}-hint` : undefined;
  return (
    <label htmlFor={id} className="flex flex-col gap-1.5 font-bold">
      {label}
      <input
        id={id}
        aria-describedby={hintId}
        className="min-h-12 rounded-xl border-2 border-field bg-white px-3.5 py-3 text-[17px] font-normal text-ink focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-marigold"
        {...input}
      />
      {hint ? (
        <span id={hintId} className="text-[13px] font-normal text-ink-muted">
          {hint}
        </span>
      ) : null}
    </label>
  );
}

export function PrimaryButton({ children, disabled }: { readonly children: string; readonly disabled?: boolean }) {
  return (
    <button
      type="submit"
      disabled={disabled}
      className="min-h-12 rounded-2xl bg-teal px-6 py-3 font-bold text-white hover:bg-teal-dark focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-marigold disabled:opacity-60"
    >
      {children}
    </button>
  );
}

export function FormError({ message }: { readonly message: string | null }) {
  return (
    <p role="alert" aria-live="assertive" className="min-h-6 font-bold text-error">
      {message ?? ""}
    </p>
  );
}
