import { InvalidInputError, issueAssetDownloadUrl, listNotedPictures, type AccessContext, type MediaContext, type NotedPicture, type ReleaseAction } from "@storybook-studio/db/access";
import { aiPictureLabel } from "@/lib/aiVersions/view";

// Server-only: the pictures image moderation noted for the parent (SS-205),
// for the approval step and, with its own action, for a new share link
// (SS-103). `listNotedPictures` authorizes as that release action (the
// family's parent, grown-up PIN), and each signed, short-lived URL as
// `asset.read`.

export interface NotedPictureView {
  readonly assetId: string;
  /** Where the picture is: "Page 3". */
  readonly name: string;
  /** Null when it can't be shown right now; the book then can't be approved. */
  readonly imageUrl: string | null;
  /** The "AI helper" label on an AI version, else null. */
  readonly aiLabel: string | null;
}

function nameOf(picture: NotedPicture): string {
  if (picture.place === "cover") return "Front cover";
  return picture.place === "original_art" ? `Page ${picture.page}, first drawing` : `Page ${picture.page}`;
}

export async function loadNotedPicturesView(access: AccessContext, media: MediaContext, bookId: string, originalArt: boolean, action: ReleaseAction = "book.approve"): Promise<readonly NotedPictureView[]> {
  const pictures = await listNotedPictures(access, bookId, action, { originalArt });
  return Promise.all(
    pictures.map(async (picture) => ({
      assetId: picture.assetId,
      name: nameOf(picture),
      imageUrl: await urlOrNull(access, media, picture.assetId),
      // The words shown ("AI helper") are the same for every AI picture.
      aiLabel: picture.ai ? aiPictureLabel("magic_polish").text : null,
    })),
  );
}

/** A picture hidden since the list was read has no URL. */
async function urlOrNull(access: AccessContext, media: MediaContext, assetId: string): Promise<string | null> {
  try {
    return (await issueAssetDownloadUrl(access, media, assetId)).url;
  } catch (error) {
    if (error instanceof InvalidInputError) return null;
    throw error;
  }
}
