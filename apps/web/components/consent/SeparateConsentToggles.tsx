import { separateConsentToggles, type SeparateConsentPurpose } from "@storybook-studio/policy";
import type { ToggleChange, ToggleOutcome, ToggleReturnPath } from "@/lib/consent/toggleOutcomes";
import { ConsentSwitches } from "./ConsentSwitches";

// The "Privacy and sharing" toggles on the parent settings screen (SS-62,
// Settings mockup board). One toggle per `separate` row of the
// integral/separate-consent table (packages/policy/src/disclosures.ts), in
// its order, never bundled. The server records each change and enforces it.

export interface SeparateConsentTogglesProps {
  /** The separate consents the family has granted. Everything else is off. */
  readonly granted: ReadonlySet<SeparateConsentPurpose>;
  /** Separate consents need VPC first. Without it every toggle is off and locked. */
  readonly vpcGiven: boolean;
  /** Changing a toggle needs the grown-up PIN (SS-65). Until it is entered, the toggles show their state but are locked. */
  readonly locked?: boolean;
  /** Saves one change and says how it ended, without leaving the page (SS-242). */
  readonly save: (change: ToggleChange) => Promise<ToggleOutcome>;
  /** The form's own action, for a page without JavaScript: saves and comes back to `returnTo`. */
  readonly action: (formData: FormData) => Promise<void>;
  /** The page the toggles are on (SS-66): the consent page or the privacy dashboard. */
  readonly returnTo: ToggleReturnPath;
  /** The last change was saved by the form's own action. */
  readonly saved?: boolean;
}

export function SeparateConsentToggles({ granted, vpcGiven, locked = false, save, action, returnTo, saved = false }: SeparateConsentTogglesProps) {
  return (
    <ConsentSwitches
      switches={separateConsentToggles.map(({ purpose, title, summary }) => ({ purpose, title, summary, on: vpcGiven && granted.has(purpose) }))}
      disabled={!vpcGiven || locked}
      save={save}
      action={action}
      returnTo={returnTo}
      savedBefore={saved}
    />
  );
}
