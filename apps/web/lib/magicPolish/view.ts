import { getMagicPolishStatus, type AccessContext, type ImageRequestFeature } from "@storybook-studio/db/access";
import type { AiLabelView } from "@/components/ai/types";
import type { PictureRequestStatus } from "@/components/editor/useAiPictureRequest";
import { aiPictureLabel } from "@/lib/aiVersions/view";
import { openPictureHelpers } from "./open";

/** What the editor shows of one AI picture helper on a page. */
export interface PictureHelperView {
  /** The "AI helper" label every AI version carries. */
  readonly label: AiLabelView;
  /** The page's latest request, so a reload keeps waiting for one still queued or running. Never why one failed. */
  readonly latest: PictureRequestStatus | null;
}

export interface PictureHelpersView {
  /** Magic Polish (SS-84). */
  readonly magicPolish?: PictureHelperView;
  /** Page pictures from the page's words (SS-237). */
  readonly pagePictures?: PictureHelperView;
}

/**
 * The AI picture helpers the editor offers on a page: only to someone who may
 * change the page's picture, at AI level Full, each while it is switched on
 * for the family (`openPictureHelpers`). This only hides the panels: the
 * server actions, the data-access layer and the job check again. A page with
 * no drawing or no words yet gets them too: Magic Polish waits for the first
 * drawing save (Codex, PR #114), a page picture for the first words, and the
 * server refuses a page with nothing to start from.
 */
export async function loadPictureHelpersView(ctx: AccessContext, pageId: string, canIllustrate: boolean): Promise<PictureHelpersView> {
  if (!canIllustrate) return {};
  const open = await openPictureHelpers(ctx, pageId, ["magic_polish", "page_picture"]);
  const view = async (feature: ImageRequestFeature): Promise<PictureHelperView | undefined> => {
    if (!open.has(feature)) return undefined;
    const latest = await getMagicPolishStatus(ctx, { pageId, feature });
    return { label: aiPictureLabel(feature), latest: latest === null ? null : { status: latest.status, versionsSaved: latest.versionsSaved } };
  };
  const [magicPolish, pagePictures] = await Promise.all([view("magic_polish"), view("page_picture")]);
  return { ...(magicPolish === undefined ? {} : { magicPolish }), ...(pagePictures === undefined ? {} : { pagePictures }) };
}
