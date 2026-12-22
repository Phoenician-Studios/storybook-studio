# Image moderation (SS-107)

Product plan §6 (Moderation) and §3.3a (Guardrails): every upload, drawing export and AI image is moderated before it is shown or printed. Blocked images are hidden and go to the staff review queue ([staff-review.md](staff-review.md)). Added 2026-12-17. Positions marked **interim** are interim, pending attorney review.

**Moderation is switched off today.** The vendor isn't signed (see [The vendor](#the-vendor-azure-ai-content-safety)), so no image is sent anywhere and no image passes moderation. The code paths are built and tested with test doubles.

## What may be shown or printed

Every `asset` row has a `moderation_status` (migration 0030). `moderationAllowsDisplay` in `packages/db/src/access/media/moderation.ts` is the one rule; every path that serves, lists, picks or prints an image asks it.

| Status | What it is | Shown or printed? |
|---|---|---|
| `unchecked` | Not checked yet: a child's canvas drawing (page drawings, saved characters), and every asset from before SS-107 | Yes, while moderation is off for the family. While it is on, the release gate needs it checked first (below) |
| `held` | Must pass moderation before anyone sees it: uploads (photos of paper drawings, SS-74) and AI images (Magic Polish, SS-83) | No. While moderation is off they stay held |
| `passed` | The vendor checked it and the [decision table](#the-decision-table-ss-205) lets it through, or a reviewer approved its flag | Yes |
| `blocked` | Moderation flagged it | No, only to staff through the review queue, until a reviewer approves it |

**The user's decision (2026-12-17, option A, interim).** Uploads and AI images fail closed: they are never shown or printed until they pass. Children's own canvas drawings stay visible in the editor and preview, and go into the PDF and print, as `unchecked` while moderation is off. Once moderation is on for a family (a signed vendor and the `image-moderation` flag), every drawing is checked when saved, and approval and the PDF need every picture in the book checked and passed, drawings saved before the switch-on included. A blocked image is hidden everywhere, goes to the review queue and holds the book.

**Open, for the attorney.** The interim legal positions disagree: SS-108 (CSAM hashing) says every upload *and canvas export* goes to quarantine and is shown only after the scan; SS-109 (abuse protocol) says drawings aren't classified at launch. Option A follows SS-109 for canvas drawings while moderation is off, and SS-108 for uploads (photo upload stays off until hash matching is live, SS-108). **[ATTORNEY]**

## The decision table (SS-205)

**Owner decision (2026-12-22, child safety):** "As long as a parent gives the go on a kid's story, we can let them pass." It follows SS-203, where the old bar (any score above 0) held 6 of 30 benign action pictures, all at Violence 2 ([moderation-eval.md](moderation-eval.md#benign-action-themes-ss-203)).

| Hate, SelfHarm, Sexual | Violence | Decision |
|---|---|---|
| All 0 | 0 | Passes |
| All 0 | 2 | **Passes with the note `fantasy_violence`**, shown to the parent before they approve |
| All 0 | 4 or 6 (and any other level above 0) | Held |
| Any above 0 | Any, 2 included | Held |

A failed call, a timeout, an unreadable answer or an image over 4 MB still never passes. The table is the same for every picture: AI versions, drawings and uploads. Its one place in code is `decideImage` in `packages/ai/src/moderation/image/decision.ts`, tested row by row in `packages/ai/test/imageDecision.test.ts`. Text moderation and Story Coach are not affected.

**The note.** `asset.moderation_note` (migration 0038) holds the fixed code `fantasy_violence`, which stands for the category and severity (Violence 2), and nothing else. It is stored with the pass and never cleared: a repeat check leaves a decided picture alone, and a Magic Polish version keeps what the AI client's check noted even if the check of the stored file finds nothing. Children see no sign of it.

**The parent sees it before approving** ([approval.md](approval.md#pictures-the-safety-check-noted-ss-205)). `listNotedPictures` lists the noted pictures the book shows; `approveBook` refuses until the approval says each was shown. If a picture is noted after the approval (a drawing checked only once moderation was switched on), the trigger `book_content_on_asset_moderation_note` sends the approved book back to review. Making a share link (SS-103) shows the parent the same list and refuses in the same way ([share-links.md](share-links.md)). The gallery isn't built yet: it must do the same, by calling `listNotedPictures` with its own release action.

**What doesn't change by itself.** A Violence 2 picture held before SS-205 stays held until a reviewer decides. A picture a reviewer approves gets no note, unless a check had already noted it.

## Where it is enforced

| Path | What happens to a hidden (`held` or `blocked`) image |
|---|---|
| `issueAssetDownloadUrl` | Refused (`InvalidInputError`). The flipbook, the version history and the Magic Polish picker show "no picture" |
| `readSignedMedia` (`/media/<token>`) | 404, re-checked on every request, so a URL issued before a block stops working at once. Only a staff review grant (`rv`, minted by `issueReviewPictureUrl`) serves a hidden image |
| AI versions (`listAiVersions`, `chooseAiVersion`, `getBookAiState`) | A new version is saved `held`: not listed, not choosable. A chosen version that is later blocked stops being the page's picture: the original shows again |
| `shownPictures` (print, preflight) | A hidden chosen AI version doesn't count; the original is used |
| Release gate (`checkBookForRelease`, `approveBook`) | A page or cover showing a hidden picture holds the book with the generic "being checked" message. With `picturesMustPass` (moderation on), an `unchecked` one holds it too, a chosen AI version included. Checked again in the approving write's SQL |
| The book's content revision (trigger `book_content_on_asset_moderation`, migration 0030) | When an image the book shows (a page's drawing, the front cover's picture, a chosen AI version) moves between shown (`unchecked`, `passed`) and hidden (`held`, `blocked`), the book's `content_revision` goes up and an approved book goes back to review, like any other change to what it prints (migration 0024). So an approval or a PDF made before a block never counts afterwards. Passing an `unchecked` image changes nothing the book shows, so it doesn't count |
| Open image flags (`openBookFlagsWhere`) | An image flag holds the book only while the book shows that image (a page's drawing, the front cover's picture or a chosen AI version). A redrawn page's old drawing can stay in the page history, still blocked and still in the staff queue, without holding the corrected book. Restoring it shows it again, and then the book is held again |
| PDF (`requestBookPdf`, `getBookPdf`, `readBookPdf`, the PDF gate) and print (`startPrintRender`, `savePrintRender`, `renderGate`) | Refused while a page or the cover shows a hidden picture (`picture_hidden` in the print job's log). Requesting, handing out and downloading a PDF also take `picturesMustPass`, so a PDF made while moderation was off isn't served once it is on until every picture passed. Print does the same (SS-184): while the family's `image-moderation` flag is on, an `unchecked` picture holds the job (`picture_unchecked`, which also alerts), checked when the job starts and again in the write that stores the PDFs |

The editor's canvas is the child's own strokes (Yjs), not the stored PNG, so a blocked drawing's strokes stay in the editor for the people working on the book. What is hidden is the stored image: preview, PDF, print, version history and anything served from R2.

## Running a check

| Function | Who | What |
|---|---|---|
| `moderateAsset(ctx, media, moderator, assetId)` | `asset.moderate` (new): whoever stored the image, or the family's parent; VPC (`childDataActions`). Never staff, co-authors on someone else's picture, or jobs | Checks one ready book image that is `unchecked` or `held` (at most 4 MB, read from R2). `passed` marks it passed. `flagged` marks it `blocked` and files one open `moderation_flag` (source `image_moderation`, the category, the asset, its page or book, the time) in the same batch. `unavailable` changes nothing. While moderation is on, an image it can't check (over 4 MB, or bytes that aren't the claimed type) gets an open flag (category `other`) for a person instead, so the book isn't held with nobody able to clear it; a reviewer's approval passes it, a block hides it. Family-level pictures (the character library) aren't checked here: a placed character is part of the page drawing, which is |
| `moderateBookPictures(ctx, media, moderator, bookId)` | `book.read`, then `asset.moderate` on each picture | Checks every page drawing, chosen AI version and the front cover picture not checked yet. A picture whose check fails counts as not passed; the others are still checked. The boundary runs it before a release while moderation is on |

In the app (`apps/web/lib/moderation/server.ts`):

- `setPageDrawingAction` calls `moderateStoredImage` after the drawing is saved. It never fails the save and the child is never told the result.
- The print-checks page, `approveBookAction` and the PDF routes (request, hand-out and download) call `releasePictureOptions`: while moderation is on for the family it checks the book's unchecked pictures, then asks the gate to require every picture passed. A failed check still holds the release.
- `imageModeratorFor()` returns null while no vendor is configured, so today nothing is read from R2 for moderation and nothing is sent.

Uploads (SS-74, built 2026-12-18, [paper-drawings.md](paper-drawings.md)) call `moderateAsset` on both stored pictures (the kept original and the cleaned-up one) right after processing; both are stored `held`, and the editor shows "Being checked" until they pass. Magic Polish (SS-83, built 2026-12-20) does the same: each released image is stored `held`, then the job checks the stored file (`moderateMagicPolishVersion`, the same check as `moderateAsset`, authorized as `magicPolish.run`) ([ai-gateway.md](ai-gateway.md#magic-polish-ss-83)). The AI client also moderates every AI image output before release (packages/ai `createOutputModerator`): a flagged one is dropped and flagged (source `ai_output`), an unchecked one withheld.

## The moderator

`packages/ai/src/moderation/image/`:

| File | What |
|---|---|
| `moderator.ts` | `createImageModerator`: no classifier (no signed vendor) or the flag off: `unavailable`. The image must be PNG, JPEG or WebP with matching file signature bytes, at most 4 MB. Then the vendor's verdict, or `unavailable` if the call fails. Never `passed` by default. `enabledFor(family)`: a classifier and the flag on. Logs codes only, never the image, a size or an ID |
| `classifier.ts` | `createGatewayImageClassifier`: null unless the provider is on `AI_ENABLED_PROVIDERS` **and** recorded with signed terms in `vendorTerms` (both gates, like every AI provider). Calls AI Gateway with payload logging off, the cache skipped and `{"feature":"image_moderation"}` as the only metadata |
| `azure.ts` | Azure AI Content Safety "Analyze image": the request body (the image as base64 and the four categories) and reading the answer. What passes and what is held is in `decision.ts`. A missing category or unreadable answer throws |
| `decision.ts` | `decideImage`: [the decision table](#the-decision-table-ss-205). A child-safety finding (sexual content, self-harm) always names the flag, so the second-reviewer rule applies even when another category scored higher; the severity is the worst overall |
| `output.ts` | `createOutputModerator`: AI text to the text moderator (SS-159), AI images to the image moderator |

`serverImageModerator(env, flags)` (wiring.ts) builds it for a Worker; `createServerAiClient` uses it for AI image output.

It is a safety check, not an AI helper: the child's AI level and the `ai-helpers` kill switch don't apply. It is the `safety_moderation` disclosure in `packages/policy/src/disclosures.ts` (integral, no toggle). The flag is `image-moderation` (`packages/flags`), off by default; off is the safe value.

## The vendor: Azure AI Content Safety

The user's choice (Jira SS-107, 2026-12-17). Microsoft's Content Safety privacy page says inputs aren't stored, used for training or seen by staff, and stay in the chosen region. That is not a signed agreement, so the vendor is recorded **unsigned** in `vendorTerms` (`azure-content-safety`, all terms false, `signedOn: null`) and is enabled nowhere with signed terms. Since SS-199 (owner decision, 2026-12-20) staging's demo mode calls it unsigned, with synthetic data only, never in production ([ai-gateway.md](ai-gateway.md#demo-mode-dev-and-staging-ss-199)).

**Still open before it can be switched on:**

1. Create the Content Safety resource in a US region and confirm Microsoft's data agreement (DPA) covers it.
2. Confirm the terms allow use with children (Legal Workplan §2.4 and §2.8).
3. Record Azure as signed in `vendorTerms` (a PR citing the agreement and the date).

**Then, to switch it on in an environment:**

1. Create the account's AI Gateway custom provider with slug `azure-content-safety`, base URL the resource's endpoint and the resource key in its headers as `Ocp-Apim-Subscription-Key` (the exact set-up is in [ai-gateway.md](ai-gateway.md#azure-ai-content-safety-through-the-gateway); our requests never carry the key). Nothing about Azure goes in this repo or a Worker.
2. Add `azure-content-safety` to that environment's `AI_ENABLED_PROVIDERS` in `apps/web/wrangler.jsonc`.
3. Turn on the `image-moderation` flag in that environment's Flagship app (by family cohort for a staged rollout). The web app and the jobs Worker read the same Flagship app; from then on print jobs for those families need every picture passed (SS-184).

## Review queue

An image flag shows in the queue like any flag. "Show the flagged image" opens it through `issueReviewPictureUrl` (audited, 5 minutes, staff only). Approve marks the image `passed` and shows it again; block keeps it `blocked` and holds the book; request a change keeps the flag open: the family redraws the page, and the old drawing's flag then no longer holds the book (it stays in the queue until a reviewer closes it; deleting the old drawing deletes its flag). Child-safety categories (`sexual_content`, `self_harm`) follow the second-reviewer rule.

## Data and retention

| Data | Where | Kept |
|---|---|---|
| Moderation state | `asset.moderation_status`, `asset.moderated_at` | With the asset |
| The note for the parent (SS-205) | `asset.moderation_note`: a fixed code, no content and nothing about the child | With the asset: it goes with its book, page or family |
| A flag | `moderation_flag` (category, asset, page, book, time; never the image or what matched) | The `moderation_flags` row: 12 months after it is resolved; goes with its asset, page, book or family |
| A blocked image | R2, as before, hidden | With its book, page or family, like any book file. While its flag is open it is never deleted by a redraw (`setPageDrawing`) or the nightly AI-version purge, so the reviewer can still see it |

Nothing else is stored: no copy of the image, no vendor response, no score beyond that code. Logs carry outcomes, categories, severities and reason codes only.

## Known limits

- **Print jobs** (SS-184). The print job (jobs Worker, `workers/jobs/src/print/pictureRule.ts`) reads the family's `image-moderation` flag and, while it is on, refuses to print a picture that hasn't passed. It reads the flag alone, not the vendor settings: it never checks an image, so it doesn't need them, and a flag turned on before the vendor is set up holds print jobs instead of printing unchecked pictures (fail closed; the switch-on steps above set up the vendor first). The job can't check a picture itself (`asset.moderate` is never a job's action), so a job held as `picture_unchecked` alerts and waits until the picture is checked: by the parent's release check or by staff.
- **Checkout** (SS-98, not built yet). Checkout must call `checkBookForRelease` with `releasePictureOptions(...)` before it creates an order or a print job, so a book with an unchecked picture is refused at checkout, with its pictures checked first, instead of reaching the print job's hold above.
- **A flag service outage.** The flags package treats a flag it can't evaluate as off (its fail-safe rule). For image moderation, off means canvas drawings go through unchecked, as in option A while moderation is off. Held and blocked images never do.

## Evaluation (SS-58, SS-203)

The eval on the synthetic sketch set and on real Magic Polish outputs (staging, 2026-12-21) found no false holds and a check time of 375 ms at p50 and 644 ms at p95. See [moderation-eval.md](moderation-eval.md). True-positive recall was not tested there.

On 30 benign action pictures (SS-203, same day) the bar at the time (any severity above 0) held **6 of 30** (20%, 95% interval 9.5–37.3%), all Violence at Azure's lowest level: people holding a sword up, and one red paint splash. That led to the owner's decision of 2026-12-22 and [the decision table](#the-decision-table-ss-205) (SS-205): the same six pictures now pass with a note for the parent.

## Not in scope

Matching against known child abuse image lists and NCMEC reporting (SS-108). Azure AI Content Safety does no hash matching. A blurred-by-default review viewer (SS-108's position for classifier hits) is SS-108's too.

## Tests

`packages/ai/test/imageDecision.test.ts` (the decision table), `packages/db/test/access/notedPictures.authz.test.ts` (the note, who may list noted pictures, the approval), `packages/ai/test/imageModeration.test.ts` (adapter, classifier gates, moderator, AI image output), `packages/db/test/access/imageModeration.authz.test.ts` (allowed, denied, cross-family; each outcome; hidden images never served; release gate; staff review), the AI-version, book PDF and media tests, the policy matrix rows for `asset.moderate`, and `apps/web/lib/moderation/server.test.ts` and the drawing, approval, preview and PDF route tests.
