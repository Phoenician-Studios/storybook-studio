import type { InputHTMLAttributes } from "react";
import { Button } from "@/components/ui/Button";

// Labelled form field and buttons for the parent account screens. Parent
// density on the grown-up skin (SS-185, docs/skins.md): 44 px targets, 16–17 px text.

interface FieldProps extends InputHTMLAttributes<HTMLInputElement> {
  readonly label: string;
  readonly hint?: string;
  /** Our words for a missing or wrong value, and for a repeat of another field (components/forms). */
  readonly "data-error"?: string;
  readonly "data-match"?: string;
  readonly "data-match-error"?: string;
}

export function Field({ label, hint, id, ...input }: FieldProps) {
  const hintId = hint ? `${id}-hint` : undefined;
  return (
    <label htmlFor={id} className="flex flex-col gap-1.5 font-strong">
      {label}
      <input
        id={id}
        aria-describedby={hintId}
        className="min-h-control rounded-field border-card border-field bg-white px-3.5 py-2 text-[17px] font-normal text-ink focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-focus"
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
    <Button type="submit" disabled={disabled}>
      {children}
    </Button>
  );
}

export function FormError({ message }: { readonly message: string | null }) {
  return (
    <p role="alert" aria-live="assertive" className="min-h-6 font-strong text-error">
      {message ?? ""}
    </p>
  );
}
