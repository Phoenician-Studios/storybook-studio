# Photos of paper drawings (SS-74)

"Upload paper drawings: photo or scan → automatic crop, background clean-up, color boost and de-skew, so kids can still draw on paper" (product plan §3.3, Illustration studio). Photos of paper drawings are personal information (Legal Workplan §1 item 5). Added 2026-12-18. Positions marked **interim** are interim, pending attorney review.

**Photo upload is switched off.** It needs the Cloudflare Images binding (`IMAGES`) in the Worker *and* the `paper-drawing-upload` flag on for the **book's** family (never an invited co-author's own family: the data-access functions ask the gate for the book's family). Neither is set anywhere. The flag must stay off until upload-time hash matching (SS-108) is live: the interim legal positions say photo upload doesn't launch before it. Image moderation (SS-107) is off too, so even a family that could upload would see every photo as "Being checked".

## How it works

| Step | Where | What |
|---|---|---|
| Open | Editor, **Photo of paper** in the tool rail (the Editor board) | Shown to whoever may change the page's picture (`page.illustrate`). **Take a photo** (the camera, `capture="environment"`) or **Choose one** (a file). PNG, JPEG or WebP, at most 15 MB. "Hear how" reads the help aloud |
| Upload | `startPaperDrawingUploadAction` → `createPaperDrawingUpload` | Off (`reason: "off"`) unless upload is on for the family. Needs `page.illustrate` on the page and `asset.upload` on its book: **verifiable parental consent first**, checked on the server, and again when the bytes arrive. Registers the raw upload (kind `upload`, under `raw/`, `held`, `delete_after` 24 hours) and a `paper_drawing` row, at most 30 per book, then returns a 5-minute signed PUT URL |
| Process | `processPaperDrawingAction` → `processPaperDrawing` | Only whoever uploaded it. Reads the raw bytes and **removes every metadata block** (EXIF with GPS location and camera, XMP, IPTC, comments, ICC, JFIF and JFXX thumbnails; `media/imageMetadata.ts`) before anything else sees them, keeping only the EXIF orientation to turn the photo upright. Then the processor (below) makes the kept original and, at AI level Light or Full, the cleaned-up picture. Its output is stripped again. Both are stored as book `drawing` assets, **`held`**, and the raw upload is deleted in the same batch (on legal hold it waits for the nightly rule). A photo that can't be read or processed is deleted |
| Moderate | `moderateStoredImage` on each stored picture | SS-107's path, unchanged. Until a picture passes, it gets no URL, isn't served and can't be placed. A check that couldn't run (moderation off, the vendor down) runs again whenever the uploader or the parent lists the book's paper drawings (`awaitingModeration`), and on a repeat of processing. Today moderation is off, so they stay held |
| Show | `listPaperDrawingsAction` → `listPaperDrawings` (`book.read`) | Newest first. A picture gets a 5-minute signed URL only once moderation passed it; until then the tile shows an hourglass and "Being checked". Works whatever the flag, so a family always sees what it uploaded |
| Use | Editor only | **Tidied up** is picked first; **As I drew it** (the original) is one tap away. **Put it on my page** adds it to the picture like a character (a `character` drawing item with `source: "paper"`), to move and resize. Saving the page bakes it into the page's PNG through `setPageDrawing`, so roles, credits, page history and the content-revision triggers apply as for any drawing. A paper drawing's own files can never become a page's picture directly (`setPageDrawing` refuses them) |
| Remove | `removePaperDrawingAction` → `deletePaperDrawing` | `asset.delete` on the original: the family's parent, or whoever uploaded it. Both pictures, any raw upload left and their R2 objects go in one batch, the files looked up in SQL when it runs. Refused on legal hold, and while a picture has an open moderation flag (it stays for the reviewer, as in `setPageDrawing`; deleting the child or the account still deletes it). Pages it was put on keep it |

## The processor

`apps/web/lib/paperDrawing/`:

| File | What |
|---|---|
| `processor.ts` | `createPaperDrawingProcessor(images)`. **Cloudflare Images** (the Workers `IMAGES` binding) decodes the photo and scales it down to at most 2,000 px (about 3 MP, so the few RGBA copies alive at once stay well inside a Worker's 128 MB; the background clean-up works in place), then encodes the results as JPEG. The colour boost is Images' `saturation` (1.35) and `contrast` (1.1). Only `width`, `height`, `fit`, `saturation` and `contrast` are ever sent; never `segment` (machine-learning background removal) or `gravity: "face"` (face cropping) |
| `cleanup.ts` | The steps Images can't do. **Upright**: the EXIF orientation. **De-skew and crop**: the sheet is the bright region (Otsu's threshold) on a small copy; its outline's smallest rectangle gives the tilt (up to 20°) and the crop. Images only rotates by 90°, so the de-skew is ours. **Background clean-up**: the paper's brightness per 32 px block (a high percentile, so the drawing doesn't count) is divided out, so shadows and grey light turn white and the marks keep their colour. A scan (paper filling the frame) isn't cropped or turned |
| `png.ts` | A small PNG reader and writer on the runtime's (De)CompressionStream. The writer emits IHDR, IDAT and IEND only |
| `server.ts` | `paperDrawingProcessorFor(familyId)`: null unless the binding and the flag are both there |

Not AI. No model is called, nothing leaves Cloudflare, and nothing looks for, detects or recognizes faces. **Interim:** clean-up still follows the AI level, because the parent's AI level labels list "paper-drawing clean-up" under Light. As in `getAiLevelForPage`, the lowest level counts: the acting child, the drawing's child and every child on the book. If any is Off, only the original is kept. It isn't logged in the AI-use log or labelled as AI.

## Data and retention

| Data | Where | Kept |
|---|---|---|
| The raw upload | R2 `raw/`, asset kind `upload` | Deleted when processed; within 24 hours if processing fails or never runs (nightly `raw_uploads` rule, which also deletes the empty `paper_drawing` row); the bucket's lifecycle rule on `raw/` is the backstop. A family on legal hold keeps it until the hold ends |
| The kept original and the cleaned-up picture | R2 `media/`, book `drawing` assets, `held` until moderation passes them | Schedule row `paper_drawings` (**interim**, direct notice `direct-notice-2026-12-interim-16`): as long as the book. Deleted with the book (cascade), the child whose drawing it is (`childAssets`), the account (and the inactive-account rule), or by `deletePaperDrawing` |
| `paper_drawing` (migration 0031) | D1 | IDs and times only: family, book, the three files, the child whose drawing it is, when uploaded and processed. Cascades with the book, the family, the child and the kept original |

**Whose drawing.** The child who uploaded it, or, when a grown-up does, the child credited with the page's picture (as in the character library). Deleting that child deletes it.

**Privacy dashboard and download.** The kept pictures are the child's drawings: they count in the overview and go in the ZIP, except a picture moderation **blocked**, which is never handed back.

**Legal hold** (SS-167) blocks every deletion above in SQL (`notOnLegalHold`).

## Open decisions

- **[ATTORNEY] SS-108 quarantine.** SS-108's interim position: "Every upload and canvas export goes to a quarantine R2 prefix and is shown only after the scan." Here the raw upload is under `raw/`, and the kept files are under `media/` but `held`: no URL is issued or served until they pass, which is a logical quarantine, not a separate prefix. SS-108 also wants the scan **before** processing; when it is built, it runs on the raw upload before `processPaperDrawing`. Photo upload stays off until then.
- **[ATTORNEY] Keeping the original.** SS-115's schedule says raw uploads are deleted after processing. This keeps the photo, without its metadata, as the child's drawing (the ticket's "with the original kept"). The direct notice says so (interim-16), and the raw upload is still deleted.
- **Cloudflare Images.** Not named as a processor in the SS-53 data map. It is Cloudflare (already a service provider for hosting); confirm the Cloudflare DPA covers Images, and add it to the vendor registry and a DPIA (SS-118).
- **Clean-up and the AI level.** Interim, as above. If clean-up isn't an AI helper, the Light label should change instead.
- **[ATTORNEY] Removing a flagged photo.** Interim: a paper drawing with an open moderation flag can't be removed from the tray until a reviewer decides, so the staff review (and SS-108's evidence) isn't deleted with it. Deleting the child or the whole account still deletes it, unless the family is on legal hold.
- **To switch it on in an environment:** SS-108 live first; then add `"images": { "binding": "IMAGES" }` to that environment in `apps/web/wrangler.jsonc` (no resource ID; billed as Images unique transformations) and run `npm run cf-typegen`; then turn on `paper-drawing-upload` in its Flagship app. Image moderation (SS-107) must be on too, or every photo stays "Being checked".

## Tests

`packages/db/test/imageMetadata.test.ts` (metadata removal, synthetic JPEG, PNG and WebP), `packages/db/test/access/paperDrawings.authz.test.ts` (local D1 and R2: allowed, denied, cross-family, no consent, limit, the processor sees no metadata, AI level Off, held until moderation passes, `setPageDrawing` refuses, deletion, legal hold, child deletion, the nightly rule), `apps/web/lib/paperDrawing/paperDrawing.test.ts` (PNG, orientation, de-skew, background, the Images options), `apps/web/lib/editor/paperDrawingActions.authz.test.ts`, the page route test and `components/editor/PaperDrawing.test.tsx`.
