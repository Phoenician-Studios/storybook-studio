import type { AiLabelView } from "@/components/ai/types";

// Page drafts (SS-235, SS-240), as the editor's client components see
// them. They never import packages/ai or the data-access layer.

export type PageDraftFailure =
  | "signed_out"
  | "needs_plan"
  | "too_long"
  | "personal_details"
  | "safety_wording"
  | "check_words"
  | "no_draft"
  | "unavailable";

export type PageDraftActionResult =
  | { readonly ok: true; readonly draft: string; readonly label: AiLabelView }
  | { readonly ok: false; readonly reason: PageDraftFailure };
