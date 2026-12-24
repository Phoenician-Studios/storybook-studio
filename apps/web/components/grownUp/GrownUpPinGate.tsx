import type { GrownUpPinStatus } from "@storybook-studio/db/access";
import { unlockGrownUpAction } from "@/lib/grownUp/actions";
import type { GatedPath } from "@/lib/grownUp/paths";
import { PinInput } from "./PinInput";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { TextLink } from "@/components/ui/TextLink";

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
  /** How long the PIN lasts here, when it isn't the usual 10 minutes (a share link asks each time, SS-103). */
  readonly lasts?: string;
  /** The `pinError` from the last attempt, if any. */
  readonly error?: string | undefined;
  /** Distinguishes several gates on one page. */
  readonly id?: string;
}

export function GrownUpPinGate({ status, next, purpose, lasts = "It stays unlocked on this device for 10 minutes.", error, id = "grown-up-pin" }: GrownUpPinGateProps) {
  const headingId = `${id}-h`;
  if (!status.isSet) {
    return (
      <Card aria-labelledby={headingId} gap={2} padding="md">
        <h3 id={headingId} className="text-lg font-semibold">
          Set your grown-up PIN first
        </h3>
        <p className="leading-relaxed text-ink-muted">
          You need a grown-up PIN to {purpose}. It’s a 4-digit PIN, separate from your password, that keeps these
          choices away from the children.
        </p>
        <TextLink href={`/settings/grown-up-pin?next=${encodeURIComponent(next)}`} className="self-start">
          Set your grown-up PIN
        </TextLink>
      </Card>
    );
  }
  const message = error ? (pinErrors[error] ?? pinErrors.failed) : null;
  return (
    <Card aria-labelledby={headingId} padding="md">
      <h3 id={headingId} className="text-lg font-semibold">
        Enter your grown-up PIN
      </h3>
      <p className="leading-relaxed text-ink-muted">To {purpose}, enter your grown-up PIN. {lasts}</p>
      <form action={unlockGrownUpAction} className="flex flex-wrap items-start gap-3">
        <input type="hidden" name="next" value={next} />
        <PinInput id={`${id}-input`} label="Grown-up PIN" />
        <Button type="submit" className="mt-7.5">
          Unlock
        </Button>
      </form>
      <p role="alert" aria-live="assertive" className="font-strong text-error empty:hidden">
        {message ?? ""}
      </p>
      <TextLink href={`/settings/grown-up-pin?next=${encodeURIComponent(next)}`} className="self-start text-sm">
        Forgot your PIN? Set a new one with your password
      </TextLink>
    </Card>
  );
}
