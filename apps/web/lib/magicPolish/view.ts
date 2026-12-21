import { getMagicPolishStatus, type AccessContext } from "@storybook-studio/db/access";
import type { AiLabelView } from "@/components/ai/types";
import { magicPolishLabel } from "@/lib/aiVersions/view";
import type { MagicPolishStatus } from "./actions";
import { magicPolishOpen } from "./open";

/** What the editor shows of Magic Polish (SS-84) on a page. */
export interface MagicPolishView {
  /** The "AI helper" label every AI version carries. */
  readonly label: AiLabelView;
  /** The page's latest request, so a reload keeps waiting for one still queued or running. Never why one failed. */
  readonly latest: MagicPolishStatus | null;
}

/**
 * Whether the editor offers Magic Polish on a page (SS-84): only to someone
 * who may change the page's picture, when the page has a drawing of the
 * child's to polish, at AI level Full, while the helper is switched on for
 * the family (`magicPolishOpen`). This only hides the entry: the server
 * action, the data-access layer and the job check again.
 */
export async function loadMagicPolishView(ctx: AccessContext, pageId: string, canIllustrate: boolean, hasOriginal: boolean): Promise<MagicPolishView | undefined> {
  if (!canIllustrate || !hasOriginal) return undefined;
  if (!(await magicPolishOpen(ctx, pageId))) return undefined;
  const latest = await getMagicPolishStatus(ctx, { pageId });
  return { label: magicPolishLabel(), latest: latest === null ? null : { status: latest.status, versionsSaved: latest.versionsSaved } };
}
