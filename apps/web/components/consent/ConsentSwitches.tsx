"use client";

import type { SeparateConsentPurpose } from "@storybook-studio/policy";
import { useRouter } from "next/navigation";
import { startTransition, useEffect, useOptimistic, useState, type FormEvent } from "react";
import { toggleErrorMessage, toggleUnknownMessage, type ToggleChange, type ToggleOutcome, type ToggleReturnPath } from "@/lib/consent/toggleOutcomes";
import { noteActionError } from "@/lib/outdatedPage";
import { clearToasts, showToast } from "@/lib/toast";

// The switches move as soon as they are pressed and save behind that
// (SS-242). What a switch shows while saving is only optimistic: once the
// save ends, React goes back to `on` from the server, which the save action
// has rendered again, so a refused change never stays on screen. Next sends
// the saves one at a time in the order they were made, so quick presses end
// in the state last asked for. Each switch is its own form and works without
// JavaScript too.

export interface ConsentSwitch {
  readonly purpose: SeparateConsentPurpose;
  readonly title: string;
  readonly summary: string;
  /** What is saved on the server. */
  readonly on: boolean;
}

export interface ConsentSwitchesProps {
  readonly switches: readonly ConsentSwitch[];
  readonly disabled: boolean;
  readonly save: (change: ToggleChange) => Promise<ToggleOutcome>;
  readonly action: (formData: FormData) => Promise<void>;
  readonly returnTo: ToggleReturnPath;
  readonly savedBefore: boolean;
}

type Asked = Partial<Record<SeparateConsentPurpose, boolean>>;
type Errors = Partial<Record<SeparateConsentPurpose, string | null>>;

const nothingAsked: Asked = {};

export function ConsentSwitches({ switches, disabled, save, action, returnTo, savedBefore }: ConsentSwitchesProps) {
  const router = useRouter();
  const [asked, ask] = useOptimistic(nothingAsked, (current: Asked, change: Asked) => ({ ...current, ...change }));
  const [errors, setErrors] = useState<Errors>({});
  const [saved, setSaved] = useState<boolean | null>(null);

  const saving = Object.keys(asked).length > 0;
  const failed = Object.values(errors).some(Boolean);
  // A toast (SS-241), only once every switch pressed has been saved.
  const allSaved = saved === true && !saving && !failed;
  useEffect(() => {
    if (allSaved) showToast({ topic: "consent-switches", message: "Saved." });
    else clearToasts("consent-switches");
  }, [allSaved]);

  function change(event: FormEvent, purpose: SeparateConsentPurpose, on: boolean) {
    event.preventDefault();
    setErrors((current) => ({ ...current, [purpose]: null }));
    setSaved(false);
    startTransition(async () => {
      ask({ [purpose]: on });
      let error: string | null;
      try {
        const outcome = await save({ purpose, value: on ? "on" : "off", returnTo });
        if (outcome === "signed_out") {
          startTransition(() => router.push("/sign-in"));
          return;
        }
        error = outcome === "saved" ? null : (toggleErrorMessage(outcome) ?? toggleUnknownMessage);
      } catch (cause) {
        noteActionError(cause);
        error = toggleUnknownMessage;
      }
      startTransition(() => {
        setErrors((current) => ({ ...current, [purpose]: error }));
        setSaved(error === null);
      });
    });
  }

  return (
    <>
      <p role="status" aria-live="polite" className="min-h-6 font-strong text-success">
        {/* `savedBefore`: a switch sent without JavaScript, so there is no toast. */}
        {saving ? "Saving…" : saved === null && savedBefore ? "Saved." : ""}
      </p>
      <ul className="flex flex-col">
        {switches.map(({ purpose, title, summary, on: savedOn }) => {
          const on = asked[purpose] ?? savedOn;
          const titleId = `toggle-${purpose}`;
          const bodyId = `toggle-${purpose}-body`;
          return (
            <li key={purpose} className="flex items-center gap-4 border-t border-line py-3.5">
              <div className="min-w-0 flex-1">
                <div id={titleId} className="font-strong">
                  {title}
                </div>
                <p id={bodyId} className="mt-0.5 text-sm leading-relaxed text-ink-muted">
                  {summary}
                </p>
                <p role="alert" aria-live="assertive" className="mt-1 font-strong text-error empty:hidden">
                  {errors[purpose] ?? ""}
                </p>
              </div>
              <form action={action} onSubmit={(event) => change(event, purpose, !on)} className="flex flex-none items-center gap-2">
                <input type="hidden" name="purpose" value={purpose} />
                <input type="hidden" name="value" value={on ? "off" : "on"} />
                <input type="hidden" name="returnTo" value={returnTo} />
                <span aria-hidden="true" className="w-7 text-sm font-strong text-ink-muted">
                  {on ? "On" : "Off"}
                </span>
                <button
                  type="submit"
                  aria-pressed={on}
                  aria-labelledby={titleId}
                  aria-describedby={bodyId}
                  disabled={disabled}
                  className="flex min-h-control min-w-[60px] items-center justify-center rounded-full focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-focus disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <span
                    className={`flex h-[34px] w-[60px] items-center rounded-full p-[3px] transition-colors motion-reduce:transition-none ${on ? "bg-teal" : "bg-ink-muted"}`}
                  >
                    <span
                      className={`h-7 w-7 rounded-full bg-white shadow transition-transform motion-reduce:transition-none ${on ? "translate-x-[26px]" : ""}`}
                    />
                  </span>
                </button>
              </form>
            </li>
          );
        })}
      </ul>
    </>
  );
}
