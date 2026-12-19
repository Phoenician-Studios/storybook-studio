import { separateConsentToggles, type SeparateConsentPurpose } from "@storybook-studio/policy";

// The "Privacy and sharing" toggles on the parent settings screen (SS-62,
// Settings mockup board). One toggle per `separate` row of the
// integral/separate-consent table (packages/policy/src/disclosures.ts), in
// its order, never bundled. Each toggle is its own form, so it works without
// JavaScript; the server records the change and enforces it.

export interface SeparateConsentTogglesProps {
  /** The separate consents the family has granted. Everything else is off. */
  readonly granted: ReadonlySet<SeparateConsentPurpose>;
  /** Separate consents need VPC first. Without it every toggle is off and locked. */
  readonly vpcGiven: boolean;
  /** Changing a toggle needs the grown-up PIN (SS-65). Until it is entered, the toggles show their state but are locked. */
  readonly locked?: boolean;
  readonly action: (formData: FormData) => Promise<void>;
  /** The page to come back to after a change (SS-66): the consent page or the privacy dashboard. */
  readonly returnTo?: "/settings/consent" | "/settings/privacy";
}

export function SeparateConsentToggles({ granted, vpcGiven, locked = false, action, returnTo }: SeparateConsentTogglesProps) {
  return (
    <ul className="flex flex-col">
      {separateConsentToggles.map((toggle) => {
        const on = vpcGiven && granted.has(toggle.purpose);
        const titleId = `toggle-${toggle.purpose}`;
        const bodyId = `toggle-${toggle.purpose}-body`;
        return (
          <li key={toggle.purpose} className="flex items-center gap-4 border-t border-line py-3.5">
            <div className="min-w-0 flex-1">
              <div id={titleId} className="font-strong">
                {toggle.title}
              </div>
              <p id={bodyId} className="mt-0.5 text-sm leading-relaxed text-ink-muted">
                {toggle.summary}
              </p>
            </div>
            <form action={action} className="flex flex-none items-center gap-2">
              <input type="hidden" name="purpose" value={toggle.purpose} />
              <input type="hidden" name="value" value={on ? "off" : "on"} />
              {returnTo ? <input type="hidden" name="returnTo" value={returnTo} /> : null}
              <span aria-hidden="true" className="w-7 text-sm font-strong text-ink-muted">
                {on ? "On" : "Off"}
              </span>
              <button
                type="submit"
                aria-pressed={on}
                aria-labelledby={titleId}
                aria-describedby={bodyId}
                disabled={!vpcGiven || locked}
                className="flex min-h-control min-w-[60px] items-center justify-center rounded-full focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-focus disabled:cursor-not-allowed disabled:opacity-50"
              >
                <span
                  className={`flex h-[34px] w-[60px] items-center rounded-full p-[3px] ${on ? "justify-end bg-teal" : "justify-start bg-ink-muted"}`}
                >
                  <span className="h-7 w-7 rounded-full bg-white shadow" />
                </span>
              </button>
            </form>
          </li>
        );
      })}
    </ul>
  );
}
