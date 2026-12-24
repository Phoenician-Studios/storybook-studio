import type { InputHTMLAttributes } from "react";

// A 4-digit PIN field (SS-65): hidden as it is typed, a number pad on
// tablets, never autofilled or remembered by the browser. One input rather
// than four boxes, so it works with screen readers, paste and password
// managers' "don't save" alike.

interface PinInputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, "type" | "size"> {
  /** The name of the PIN field this one repeats (components/forms). */
  readonly "data-match"?: string;
  readonly "data-match-error"?: string;
  readonly id: string;
  readonly label: string;
  readonly size?: "parent" | "kid";
}

export function PinInput({ id, label, size = "parent", name = "pin", ...input }: PinInputProps) {
  const kid = size === "kid";
  return (
    <label htmlFor={id} className={`flex flex-col gap-1.5 font-strong ${kid ? "text-lg" : ""}`}>
      {label}
      <input
        id={id}
        name={name}
        type="password"
        inputMode="numeric"
        pattern="[0-9]{4}"
        minLength={4}
        maxLength={4}
        autoComplete="off"
        required
        data-error="Enter all 4 digits."
        className={`${kid ? "min-h-14 w-44 text-3xl" : "min-h-control w-36 text-2xl"} rounded-field border-card border-field bg-white px-3.5 text-center font-normal tracking-[0.5em] text-ink focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-focus`}
        {...input}
      />
    </label>
  );
}
