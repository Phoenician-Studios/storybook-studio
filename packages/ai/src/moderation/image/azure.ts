import { z } from "zod";
import { maxSeverity, type ModerationSeverity } from "../categories";
import type { ImageClassifierVerdict, ImageModerationCategory } from "./categories";

// The Azure AI Content Safety adapter (SS-107): the request body for
// "Analyze image" and how its answer is read. Only the request and the
// reading live here; the call goes through AI Gateway (classifier.ts), never
// straight to Azure, and the Azure endpoint and key live in the gateway's
// custom provider (BYOK), never in this repo.
//
// API: POST {endpoint}/contentsafety/image:analyze?api-version=2024-09-01
// with { image: { content: <base64> }, categories, outputType }. The answer
// is { categoriesAnalysis: [{ category, severity }] }, severity 0, 2, 4 or 6
// with "FourSeverityLevels".
//
// The bar is the strictest Azure offers: any severity above 0 in any
// category flags the image for a person to look at (a children's product;
// fantasy violence a reviewer then approves costs a review, not a child's
// safety). Interim, pending a child-safety review of the threshold.

export const azureContentSafetyPath = "contentsafety/image:analyze";
export const azureContentSafetyQuery: Readonly<Record<string, string>> = { "api-version": "2024-09-01" };

const azureCategories = ["Hate", "SelfHarm", "Sexual", "Violence"] as const;
type AzureCategory = (typeof azureCategories)[number];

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

/** The request body: the image as base64 and every category, nothing else (no IDs, no blocklists). */
export function buildAzureImageBody(bytes: Uint8Array): Readonly<Record<string, unknown>> {
  return {
    image: { content: toBase64(bytes) },
    categories: [...azureCategories],
    outputType: "FourSeverityLevels",
  };
}

const answerSchema = z.object({
  categoriesAnalysis: z
    .array(z.object({ category: z.string(), severity: z.number().int().min(0).max(7) }))
    .min(1)
    .max(16),
});

/** Azure's 0–7 scale to ours. 0 is nothing found. */
function severityOf(level: number): ModerationSeverity | null {
  if (level <= 0) return null;
  if (level <= 3) return "low";
  if (level <= 5) return "medium";
  return "high";
}

/**
 * Read Azure's answer. Every category we asked for must be in it; anything
 * missing or unreadable throws, and the image is not passed.
 */
export async function readAzureImageVerdict(response: Response): Promise<ImageClassifierVerdict> {
  const parsed = answerSchema.safeParse(await response.json());
  if (!parsed.success) throw new TypeError("unreadable moderation answer");
  const seen = new Map<string, number>();
  for (const entry of parsed.data.categoriesAnalysis) seen.set(entry.category, entry.severity);

  const found: { category: ImageModerationCategory; severity: ModerationSeverity }[] = [];
  for (const category of azureCategories) {
    const level = seen.get(category);
    if (level === undefined) throw new TypeError("moderation answer missing a category");
    const severity = severityOf(level);
    if (severity !== null) found.push({ category: categoryMap[category], severity });
  }
  if (found.length === 0) return { flagged: false };
  // The flag keeps one category, and the review rules key on it: a
  // child-safety category (sexual content, self-harm) needs a second
  // reviewer to clear (staff-review.md). So any child-safety finding names
  // the flag, whatever else scored higher; the severity is the worst overall.
  const severity = found.map((f) => f.severity).reduce(maxSeverity);
  const protectedFinding = childSafetyImageCategories.map((c) => found.find((f) => f.category === c)).find((f) => f !== undefined);
  const named = protectedFinding ?? found.reduce((a, b) => (maxSeverity(a.severity, b.severity) === a.severity ? a : b));
  return { flagged: true, category: named.category, severity };
}

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}
