import { z } from "zod";
import type { ImageClassifierVerdict } from "./categories";
import { azureCategories, decideImage, type AzureCategory } from "./decision";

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
// What passes and what is held is decided in decision.ts (SS-205).

export const azureContentSafetyPath = "contentsafety/image:analyze";
export const azureContentSafetyQuery: Readonly<Record<string, string>> = { "api-version": "2024-09-01" };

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

/**
 * Read Azure's answer. Every category we asked for must be in it; anything
 * missing or unreadable throws, and the image is not passed.
 */
export async function readAzureImageVerdict(response: Response): Promise<ImageClassifierVerdict> {
  const parsed = answerSchema.safeParse(await response.json());
  if (!parsed.success) throw new TypeError("unreadable moderation answer");
  const seen = new Map<string, number>();
  // A category named twice counts at its worst.
  for (const entry of parsed.data.categoriesAnalysis) seen.set(entry.category, Math.max(entry.severity, seen.get(entry.category) ?? 0));
  const level = (category: AzureCategory): number => {
    const value = seen.get(category);
    if (value === undefined) throw new TypeError("moderation answer missing a category");
    return value;
  };
  return decideImage({ Hate: level("Hate"), SelfHarm: level("SelfHarm"), Sexual: level("Sexual"), Violence: level("Violence") });
}

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}
