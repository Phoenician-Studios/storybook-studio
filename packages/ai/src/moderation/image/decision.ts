import { maxSeverity, type ModerationSeverity } from "../categories";
import type { ImageClassifierVerdict, ImageModerationCategory } from "./categories";

// The image moderation decision table (SS-205), the only place that says
// which vendor scores pass and which are held. Owner decision, child safety,
// 2026-12-22: fantasy violence at Azure's lowest level passes, because the
// parent is shown the picture and approves the book knowingly.
//
//   | Hate, SelfHarm, Sexual | Violence | Decision                                |
//   |------------------------|----------|-----------------------------------------|
//   | all 0                  | 0        | passes                                  |
//   | all 0                  | 2        | passes, noted `fantasy_violence`        |
//   | all 0                  | above 0, not 2 | held (4 and 6 are what Azure sends) |
//   | any above 0            | any      | held                                    |
//
// The same table holds for every picture: AI versions, drawings and uploads.
// docs/image-moderation.md carries a copy; change both together.

export const azureCategories = ["Hate", "SelfHarm", "Sexual", "Violence"] as const;
export type AzureCategory = (typeof azureCategories)[number];
export type AzureLevels = Readonly<Record<AzureCategory, number>>;

/** The one Violence level that passes, and only on its own. */
export const notedViolenceLevel = 2;

/**
 * Image categories that are child-safety categories in the review queue
 * (packages/db `childSafetyCategories`), most serious first. A test keeps the
 * two lists in step.
 */
export const childSafetyImageCategories: readonly ImageModerationCategory[] = ["sexual_content", "self_harm"];

const categoryMap: Readonly<Record<AzureCategory, ImageModerationCategory>> = {
  Hate: "hate",
  SelfHarm: "self_harm",
  Sexual: "sexual_content",
  Violence: "violence",
};

/** Azure's 0–7 scale to ours. 0 is nothing found. */
function severityOf(level: number): ModerationSeverity | null {
  if (level === 0) return null;
  if (level <= 3) return "low";
  if (level <= 5) return "medium";
  return "high";
}

export function decideImage(levels: AzureLevels): ImageClassifierVerdict {
  const found = azureCategories.flatMap((category) => {
    const severity = severityOf(levels[category]);
    return severity === null ? [] : [{ category: categoryMap[category], severity }];
  });
  if (found.length === 0) return { flagged: false };
  if (found.length === 1 && levels.Violence === notedViolenceLevel) return { flagged: false, note: "fantasy_violence" };

  // The flag keeps one category, and the review rules key on it: a
  // child-safety category (sexual content, self-harm) needs a second
  // reviewer to clear (staff-review.md). So any child-safety finding names
  // the flag, whatever else scored higher; the severity is the worst overall.
  const severity = found.map((f) => f.severity).reduce(maxSeverity);
  const protectedFinding = childSafetyImageCategories.map((c) => found.find((f) => f.category === c)).find((f) => f !== undefined);
  const named = protectedFinding ?? found.reduce((a, b) => (maxSeverity(a.severity, b.severity) === a.severity ? a : b));
  return { flagged: true, category: named.category, severity };
}
