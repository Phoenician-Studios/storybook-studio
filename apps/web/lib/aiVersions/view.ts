import { aiOutputLabel } from "@storybook-studio/ai";
import { InvalidInputError, issueAssetDownloadUrl, listAiVersions, type AccessContext, type MediaContext, type PageAiVersions } from "@storybook-studio/db/access";
import type { AiLabelView, AiVersionChoiceView, AiVersionFeature, PagePictureView } from "@/components/ai/types";

// Server-only: turns a page's AI versions (SS-86) into what the kid screens
// show. Images go through signed, short-lived URLs (issueAssetDownloadUrl
// authorizes each one); the label comes from packages/ai, so every AI version
// carries the same "AI helper" label everywhere. Nothing here is sent to an
// AI provider.

/** The label every AI version carries (packages/ai labels.ts, SS-117), for the feature that made it. */
export function aiPictureLabel(feature: AiVersionFeature): AiLabelView {
  const label = aiOutputLabel(feature);
  return { text: label.text, kidText: label.kidText };
}

/** Synthetic display names for versions, in the order they were made ("Version 1", ...). */
function versionName(index: number): string {
  return `Version ${index + 1}`;
}

export async function pagePictureView(access: AccessContext, media: MediaContext, state: PageAiVersions): Promise<PagePictureView> {
  const url = async (assetId: string) => (await issueAssetDownloadUrl(access, media, assetId)).url;
  const versions: AiVersionChoiceView[] = [];
  // Each picker lists one feature's versions, so each feature counts from 1.
  const made = { magic_polish: 0, page_picture: 0 };
  for (const v of state.versions) {
    const { feature } = v.provenance;
    versions.push({ id: v.id, name: versionName(made[feature]++), feature, imageUrl: await url(v.assetId), inBook: v.chosen, label: aiPictureLabel(feature) });
  }
  return {
    pageId: state.pageId,
    originalImageUrl: state.originalAssetId === null ? null : await urlOrNone(access, media, state.originalAssetId),
    versions,
    shownVersionId: state.shown.kind === "ai_version" ? state.shown.version.id : null,
  };
}

/** The page's picture state for the editor and the AI picture pickers. */
export async function loadPagePictureView(access: AccessContext, media: MediaContext, pageId: string): Promise<PagePictureView> {
  return pagePictureView(access, media, await listAiVersions(access, { pageId, slot: "drawing" }));
}

/** A picture image moderation hides (SS-107) shows as no picture, like one still uploading. */
async function urlOrNone(access: AccessContext, media: MediaContext, assetId: string): Promise<string | null> {
  try {
    return (await issueAssetDownloadUrl(access, media, assetId)).url;
  } catch (error) {
    if (error instanceof InvalidInputError) return null;
    throw error;
  }
}
