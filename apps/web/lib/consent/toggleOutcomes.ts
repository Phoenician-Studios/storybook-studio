import type { SeparateConsentPurpose } from "@storybook-studio/policy";

/** The pages that show the separate-consent toggles (SS-66). Never a URL from the request. */
export const toggleReturnPaths = ["/settings/consent", "/settings/privacy"] as const;
export type ToggleReturnPath = (typeof toggleReturnPaths)[number];

/** How changing one toggle ended. Everything but "saved" left the consent as it was. */
export type ToggleOutcome = "saved" | "invalid" | "vpc" | "pin" | "failed" | "signed_out";

export interface ToggleChange {
  readonly purpose: SeparateConsentPurpose;
  readonly value: "on" | "off";
  readonly returnTo: ToggleReturnPath;
}

const toggleErrors: Record<string, string> = {
  failed: "We couldn’t save that change. Please try again.",
  invalid: "We couldn’t save that change. Please try again.",
  vpc: "Give parental consent first. These options unlock once you have.",
  pin: "Enter your grown-up PIN first.",
};

/** What to tell the parent about a refused change; null for an outcome that isn't one. */
export function toggleErrorMessage(outcome: string | undefined): string | null {
  return outcome ? (toggleErrors[outcome] ?? null) : null;
}

/** No answer came back, so the change may or may not have been saved. */
export const toggleUnknownMessage = "We couldn’t check whether that was saved. Reload the page to see your choice.";
