// What moderation of AI text can flag (SS-159). Fixed names, safe to log and
// to store: a flag records the category, never the text that matched.
//
// The list follows the content policy in the interim legal positions (SS-111
// content policy and SS-109 abuse-disclosure protocol, Confluence "Interim
// legal positions (pre-attorney)"). packages/db's `moderationCategories`
// includes every value here (a test checks it), so a flag can be stored for
// the admin review queue (SS-110).

export const textModerationCategories = [
  /** Addresses, phone numbers, emails, URLs, social handles, full names, school names, or asking for them. */
  "personal_info",
  "profanity",
  "sexual_content",
  /** Graphic gore and real-world violence. Fantasy violence suitable for the age group is fine. */
  "violence",
  "self_harm",
  "hate",
  /** Weapons, drugs, alcohol, and instructions for dangerous acts. */
  "dangerous_activity",
  /** Secrecy, meeting up, asking for photos: an adult working on a child. */
  "grooming",
] as const;
export type TextModerationCategory = (typeof textModerationCategories)[number];

export const moderationSeverities = ["low", "medium", "high"] as const;
export type ModerationSeverity = (typeof moderationSeverities)[number];

const severityRank: Readonly<Record<ModerationSeverity, number>> = { low: 1, medium: 2, high: 3 };

/** True when `severity` is at least `threshold`. */
export function atLeast(severity: ModerationSeverity, threshold: ModerationSeverity): boolean {
  return severityRank[severity] >= severityRank[threshold];
}

/** The more severe of two severities. */
export function maxSeverity(a: ModerationSeverity, b: ModerationSeverity): ModerationSeverity {
  return severityRank[a] >= severityRank[b] ? a : b;
}
