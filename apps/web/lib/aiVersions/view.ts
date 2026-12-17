import { aiOutputLabel } from "@storybook-studio/ai";
import { InvalidInputError, issueAssetDownloadUrl, listAiVersions, type AccessContext, type MediaContext, type PageAiVersions } from "@storybook-studio/db/access";
import type { AiLabelView, AiVersionChoiceView, PagePictureView } from "@/components/ai/types";

// Server-only: turns a page's AI versions (SS-86) into what the kid screens
// show. Images go through signed, short-lived URLs (issueAssetDownloadUrl
// authorizes each one); the label comes from packages/ai, so every AI version
// carries the same "AI helper" label everywhere. Nothing here is sent to an
// AI provider.

/** The label every AI version carries (packages/ai labels.ts, SS-117). */
export function magicPolishLabel(): AiLabelView {
  const label = aiOutputLabel("magic_polish");
  return { text: label.text, kidText: label.kidText };
}

/** Synthetic display names for versions, in the order they were made ("Version 1", ...). */
function versionName(index: number): string {
  return `Version ${index + 1}`;
}

export async function pagePictureView(access: AccessContext, media: MediaContext, state: PageAiVersions): Promise<PagePictureView> {
  const url = async (assetId: string) => (await issueAssetDownloadUrl(access, media, assetId)).url;
  const versions: AiVersionChoiceView[] = [];
  for (const [index, v] of state.versions.entries()) {
    versions.push({ id: v.id, name: versionName(index), imageUrl: await url(v.assetId), inBook: v.chosen, label: magicPolishLabel() });
  }
  return {
    pageId: state.pageId,
    originalImageUrl: state.originalAssetId === null ? null : await urlOrNone(access, media, state.originalAssetId),
    versions,
    shownVersionId: state.shown.kind === "ai_version" ? state.shown.version.id : null,
  };
}

/** The page's picture state for the editor and the Magic Polish picker. */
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
