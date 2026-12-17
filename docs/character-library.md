# Character library (SS-75)

"Save a drawn hero once and reuse them across pages" (product plan §3.3, Illustration studio). A child or a grown-up saves a drawing, or a part cut out of one, to the family's **My characters**, then puts it on any page of the family's books and moves, resizes and flips it there.

Not AI. The AI Character Keeper is Phase 2 (product plan §3.3a). A character is the drawn pixels themselves, cut out in the browser. Nothing recognizes, matches or generates anything, and nothing works from faces or photos.

Added 2026-12-17. Positions marked **interim** are **interim, pending attorney review**.

## How it works

| Step | Where | What |
|---|---|---|
| Save | Editor, **My characters → Save one** | **Save my whole picture**, or **Cut out a part** and drag a box on the picture. The browser draws that box at up to 150 px/in, with the longest side at most 1,200 px (`lib/drawing/character.ts`). The page's saved picture goes underneath, and each visible layer is drawn on its own buffer, as the print export does. The empty edges are trimmed, and the result is exported as a PNG with a transparent background. An empty box saves nothing ("There's nothing drawn there yet.") |
| Upload | `startCharacterSaveAction` → `createCharacterUpload` | Needs `page.read` on the page and `character.create` on the page's family. It registers a `pending` family-level `drawing` asset (no book) and a `character` row in one batch, and returns a 5-minute signed PUT URL (PNG only, at most 4 MB). The browser PUTs the bytes, then reloads the list |
| List | Page route and `listCharactersAction` → `listCharacters` | Needs `book.read` and `character.list` on the book's family. Returns finished characters only, newest first, each with a fresh 5-minute signed URL and whether this actor may remove it. The editor fetches each picture once into a `blob:` URL kept in the tab, so placing one never needs an expired URL |
| Place | Editor only | Tapping a character adds a `character` item (`lib/drawing/types.ts`) to the active layer, in the middle of the picture: its picture, size (width in inches), height-to-width ratio and `flipped`. It is selected, dragged and moved with the arrow keys like a shape or sticker, and also with **Bigger**, **Smaller**, **Flip**, **Remove** and **Done**. Each change is one undo step |
| Save the page | Unchanged | A placed character is part of the drawing. The drawing autosave renders it into the page's print PNG and saves it with `setPageDrawing` (`page.illustrate`). So the contributor roles (SS-87), page credits (SS-88), page history (SS-76) and the content-revision triggers (migration 0024, [approval.md](approval.md)) apply exactly as for any drawing: placing a character on a page of an approved book sends the book back to review |
| Remove | **My characters → Remove one** | `removeCharacterAction` → `deleteCharacter`, as `asset.delete` on the picture: the family's parent, or the child who saved it. The asset, its R2 object (through `media_deletion`) and the row (cascade) go in one batch. Pages it was placed on keep it, because it is in their pictures. Refused while the family is on legal hold, with a generic message |

At most 60 characters per family (`maxCharactersPerFamily`), checked in SQL in the insert batch.

## Who may do what

| Action | Who |
|---|---|
| `character.list`, `character.create` (new, SS-75) | The family's parents and children, with VPC (both are in `childDataActions`). Never an invited co-author: the library holds the family's children's drawings from every book, and a co-author is a third party (interim legal positions, SS-53). Never staff or a system job |
| Remove (`asset.delete`, unchanged) | The family's parent, any character. A child, only the ones they saved |
| Place on a page | Whoever may change the page's picture (`page.illustrate`). The editor shows the panel only when `getPageAbilities` says `characters` and `illustrate` |

Every refusal reaches the client as one generic outcome. Tests: `packages/policy/test/matrix.authz.test.ts` and the exhaustive matrix, `packages/db/test/access/characters.authz.test.ts` (local D1 and R2: allowed, denied, cross-family, co-author, no consent, limit, legal hold, the nightly rule, child deletion), `apps/web/lib/editor/characterActions.authz.test.ts`, the page route test, `components/editor/CharacterLibrary.test.tsx` and `lib/drawing/character.test.ts`.

## Storage

- **D1 `character`** (migration 0028): `id`, `family_id`, `asset_id` (unique; cascades from the asset), `child_profile_id` and `created_at`. It holds no name or other text, only IDs and a time.
- **`child_profile_id`** is the child whose drawing it is: the child who saved it, or, when a grown-up saves it, the child credited with the page's picture (null if none).
- **R2.** The picture is an `asset` of kind `drawing` with `book_id` null, under `media/<uuid>`, served only through signed URLs ([media-storage.md](media-storage.md)). Deleting a book never takes the library with it; deleting a character never changes a page.

## Retention and deletion

Schedule row `characters` (`packages/policy/src/retention.ts`, direct notice `direct-notice-2026-12-interim-15`). **Interim.**

| What | When | How |
|---|---|---|
| A finished character | Until the parent or the child who saved it removes it, and never longer than the account | `deleteCharacter` |
| Deleting a child (parent, consent withdrawal, inactive account, account deletion) | With the child | `childAssets` in `childDeletion.ts` includes the characters that child saved (`created_by_child_profile_id`) and those saved from their drawing (`character.child_profile_id`). The picture and R2 object go in the same batch, and the row cascades |
| Deleting the account, or an inactive account (24 months) | With the family | Every family asset is deleted, R2 included |
| A save whose picture never arrived | 24 hours after it started (`characterUploadUnfinishedHours`) | The nightly `characters` retention rule (`purgeUnfinishedCharacters`, `workers/jobs`), which skips and counts families on legal hold |

Legal hold (SS-167) blocks every one of these deletions in SQL (`notOnLegalHold`).

**Privacy dashboard and download.** A character counts as one of the child's files in the per-child overview and the JSON export. Its picture is one of the child's drawings in the ZIP (SS-166).

## Open decisions

- **[ATTORNEY]** The retention row is interim. Finished characters have no period of their own and are bounded by the account, like the family's books (`books_and_account`). The row needs adding to the SS-115 schedule on the interim legal positions page.
- **DPIA.** The Legal Workplan asks for an approved DPIA for a new data element, linked from the PR. None exists for this feature (or, as far as we can see, for earlier ones).
- **Moderation (SS-108).** Like page drawings today, characters are not scanned on upload. Drawings aren't classified at launch (SS-109), and the hash-matching quarantine for uploads and canvas exports isn't built yet. When it is, it should cover character pictures too.
- **Product.** Characters have no names. The mockup shows one ("Pip"), but a name is a child's free text that would need the story-text filter. Tiles are numbered instead ("Character 3").
- **Product.** Invited co-authors can't use the library on a family book they help with.
