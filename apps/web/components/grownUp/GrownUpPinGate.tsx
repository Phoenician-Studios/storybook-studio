import type { GrownUpPinStatus } from "@storybook-studio/db/access";
import Link from "next/link";
import { unlockGrownUpAction } from "@/lib/grownUp/actions";
import type { GatedPath } from "@/lib/grownUp/paths";
import { PinInput } from "./PinInput";

// The parent approval gate (SS-65, product plan §3.5): shown in place of a
// control that needs the grown-up PIN (changing consent or an AI level now;
// approving print, sharing and publishing in later tickets). It only asks for
// the PIN: the server opens the gate on this session and the policy layer
// checks it again on every gated action. Parents without a PIN yet (accounts
// made before SS-65) are sent to set one with their account password.

export const pinErrors: Record<string, string> = {
  wrong_pin: "That isn’t your grown-up PIN. Try again.",
  locked: "Too many tries. Wait 15 minutes, or set a new PIN with your account password.",
  invalid: "Enter your 4-digit grown-up PIN.",
  failed: "We couldn’t check your PIN. Please try again.",
};

export interface GrownUpPinGateProps {
  readonly status: GrownUpPinStatus;
  /** Where to come back to once the gate is open. */
  readonly next: GatedPath;
  /** What the PIN unlocks here, for example "change consent". */
  readonly purpose: string;
  /** The `pinError` from the last attempt, if any. */
  readonly error?: string | undefined;
  /** Distinguishes several gates on one page. */
  readonly id?: string;
}

export function GrownUpPinGate({ status, next, purpose, error, id = "grown-up-pin" }: GrownUpPinGateProps) {
  const headingId = `${id}-h`;
  if (!status.isSet) {
    return (
      <section aria-labelledby={headingId} className="flex flex-col gap-2 rounded-card border-card border-line bg-white p-5">
        <h3 id={headingId} className="text-lg font-semibold">
          Set your grown-up PIN first
        </h3>
        <p className="leading-relaxed text-ink-muted">
          You need a grown-up PIN to {purpose}. It’s a 4-digit PIN, separate from your password, that keeps these
          choices away from the children.
        </p>
        <Link href={`/settings/grown-up-pin?next=${encodeURIComponent(next)}`} className="self-start font-strong text-teal">
          Set your grown-up PIN
        </Link>
      </section>
    );
  }
  const message = error ? (pinErrors[error] ?? pinErrors.failed) : null;
  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-3 rounded-card border-card border-line bg-white p-5">
      <h3 id={headingId} className="text-lg font-semibold">
        Enter your grown-up PIN
      </h3>
      <p className="leading-relaxed text-ink-muted">To {purpose}, enter your grown-up PIN. It stays unlocked on this device for 10 minutes.</p>
      <form action={unlockGrownUpAction} className="flex flex-wrap items-end gap-3">
        <input type="hidden" name="next" value={next} />
        <PinInput id={`${id}-input`} label="Grown-up PIN" />
        <button
          type="submit"
          className="min-h-control rounded-control bg-teal px-5 font-strong text-white focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-focus"
        >
          Unlock
        </button>
      </form>
      <p role="alert" aria-live="assertive" className="font-strong text-error empty:hidden">
        {message ?? ""}
      </p>
      <Link href={`/settings/grown-up-pin?next=${encodeURIComponent(next)}`} className="self-start text-sm font-strong text-teal">
        Forgot your PIN? Set a new one with your password
      </Link>
    </section>
  );
}
