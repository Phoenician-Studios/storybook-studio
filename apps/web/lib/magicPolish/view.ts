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
 * who may change the page's picture, at AI level Full, while the helper is switched on for
 * the family (`magicPolishOpen`). This only hides the entry: the server
 * action, the data-access layer and the job check again. A page without a
 * drawing yet gets the entry too: the panel waits for the first drawing save
 * (Codex, PR #114), and the server refuses a page with nothing to polish.
 */
export async function loadMagicPolishView(ctx: AccessContext, pageId: string, canIllustrate: boolean): Promise<MagicPolishView | undefined> {
  if (!canIllustrate) return undefined;
  if (!(await magicPolishOpen(ctx, pageId))) return undefined;
  const latest = await getMagicPolishStatus(ctx, { pageId });
  return { label: magicPolishLabel(), latest: latest === null ? null : { status: latest.status, versionsSaved: latest.versionsSaved } };
}
