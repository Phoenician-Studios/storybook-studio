import { InvalidInputError, issueAssetDownloadUrl, listPageVersions, type AccessContext, type MediaContext } from "@storybook-studio/db/access";
import type { PageVersionItem } from "@/components/editor/PageHistory";

// Server-only: a page's saved versions (SS-76) as the editor's history panel
// shows them. Each earlier drawing goes through a signed, short-lived URL
// (`issueAssetDownloadUrl` authorizes each one); the times are relative, so
// the server needs no time zone.

/** "just now", "5 minutes ago", "yesterday", "12 days ago". */
export function timeAgo(then: Date, now: Date): string {
  const minutes = Math.max(0, Math.floor((now.getTime() - then.getTime()) / 60_000));
  if (minutes < 1) return "just now";
  if (minutes < 60) return minutes === 1 ? "1 minute ago" : `${minutes} minutes ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return hours === 1 ? "1 hour ago" : `${hours} hours ago`;
  const days = Math.floor(hours / 24);
  return days === 1 ? "yesterday" : `${days} days ago`;
}

export async function loadPageHistory(access: AccessContext, media: MediaContext, pageId: string, now: Date = new Date()): Promise<PageVersionItem[]> {
  const { versions } = await listPageVersions(access, pageId);
  const items: PageVersionItem[] = [];
  for (const v of versions) {
    items.push({
      id: v.id,
      reason: v.reason,
      when: timeAgo(v.savedAt, now),
      text: v.text,
      imageUrl: v.drawingAssetId === null ? null : await urlOrNone(access, media, v.drawingAssetId),
      canRestore: v.canRestore,
    });
  }
  return items;
}

/** A drawing image moderation hides (SS-107) shows as no picture. */
async function urlOrNone(access: AccessContext, media: MediaContext, assetId: string): Promise<string | null> {
  try {
    return (await issueAssetDownloadUrl(access, media, assetId)).url;
  } catch (error) {
    if (error instanceof InvalidInputError) return null;
    throw error;
  }
}
