# Parent approval gate (SS-96)

Nothing is printed or shared until a parent approves the book (product plan §3.5). Approval is unlocked with the grown-up PIN, never the account password ([auth.md](auth.md#grown-up-pin-ss-65)).

## Book status

```
draft ──submitBookForReview──▶ review ──approveBook (grown-up PIN)──▶ approved ──▶ printed
                                  ▲                                      │
                                  └──────── any change to the book ──────┘
```

| Step | Who | Function | Action |
|---|---|---|---|
| Send for approval: `draft` → `review` | The child who works on the book, or the family's parent. Not invited co-authors | `submitBookForReview` | `book.submitForReview` (VPC) |
| Approve: `review` → `approved` | The family's parent, with the grown-up PIN | `approveBook` | `book.approve` (VPC, PIN) |

Code: `packages/db/src/access/releaseGate.ts`.

`approveBook` approves only a book in `review` (a draft is refused, so every book passes through review), and only when all of these hold:

1. **The release check clears** (`checkBookForRelease` as `book.approve`, [story-text-filters.md](story-text-filters.md)): every text is scanned again and nothing holds the book (no open flag, except one the parent kept for a private print, and no staff review hold).
2. **The print checks pass** (SS-95, `getBookPreflight`) for the format the parent looked at: no blocking issue (too many pages, a picture too blurry to print, words outside the safe area). Warnings don't stop it. Checkout runs the print checks again for the format ordered.
3. **The parent was shown every noted picture** (SS-205, [below](#pictures-the-safety-check-noted-ss-205)).
4. **Nothing changed while it checked.** `approveBook` reads the book's `content_revision` right after authorizing, before any check runs, and the write requires it to be unchanged, and re-checks in SQL that no holding flag or review hold appeared.

Each refusal is a typed error the screen can show: `InvalidInputError("status")` (not in review), `BookNeedsReviewError` (the release check, with the safe `check`), `BookNotPrintReadyError` (the print checks, with codes and page numbers), `NotedPicturesNotSeenError` (show the noted pictures, then ask again) and `BookChangedError` (check again).

The approval is written to `audit_log` in the same batch: action `book.approve`, the book's ID, the parent's ID, and in `metadata` the format checked, the content revision and whether the "Original art" spread was chosen. Never the book's words, title or pictures. Approving an approved book again changes nothing and adds no row.

## Pictures the safety check noted (SS-205)

Image moderation lets a picture through when its only score is Violence 2, Azure's lowest level, and notes it ([image-moderation.md](image-moderation.md#the-decision-table-ss-205)). The owner's condition is that the parent approves knowing about it.

- **On the screen.** Above **Grown-up approval**, a **Pictures to look at** card shows each noted picture with its page (or "Front cover") and the note "Our safety check noticed some action or fantasy violence in these pictures." An AI version keeps its "AI helper" label. A book without noted pictures has no card.
- **Which pictures.** The ones the book shows, by print's rule: the chosen AI version or the original on each page (a words-only page prints none), the front cover, and, with the "Original art" spread, the originals it prints. `listNotedPictures` is authorized as `book.approve`: the family's parent, with the grown-up PIN and VPC.
- **On the server.** The form carries the IDs of the pictures the page showed, and `approveBook` refuses (`NotedPicturesNotSeenError`) if the book shows any other noted one.
- **After the approval.** A picture noted later sends the approved book back to review.

The mockup (Preview board) has no such card; it uses the grown-up skin's card and warning notice.

## The "Original art" spread (SS-131)

When some pages print an AI version of the child's drawing, the grown-up can choose, at approval, to end the printed book with an "Original art" spread: the kept original of each of those pages, captioned with its page number, on two facing pages after the story and before the About the Author and copyright pages. No AI label: they are the child's own drawings. Product plan §3.3a, "Before and after page".

- `approveBook(..., { originalArt: true })` runs the print checks on the book as printed with the spread (its pages count towards the page limits, and each original must be sharp enough at its size in the spread; those issues carry `part: "original_art"`), then stores the choice in `book.original_art_spread` in the approving write. Approving without it stores "no".
- The choice is made again each time the book is approved, so a book sent back to review keeps the last choice only until the next approval. A different choice changes what the book prints, so the approving write moves `content_revision` on with it: a PDF made for the old choice (SS-104, kept by revision) is no longer handed out, even when a staff decision sent the book back to review without an edit. The same choice again leaves the revision alone. The audit row records the revision the checks ran on.
- The print job (`loadPrintBookContent`) and the parent's PDF build the spread from the pages as they are when they render, only when the stored choice is on. The originals are book drawings, so the image-moderation gate (`hiddenPictureInBook`) already covers them.
- **On the screen.** While the book is in review and some pages print an AI version, the **Grown-up approval** panel has an **Original art spread** part naming those pages, with **Add it and check again** (reloads with `?art=1`: the print checks above run with the spread) or, once added, **Leave it out** (`?art=0`) and **See it in the flipbook**. The approval form carries the choice the checks showed, so what the parent checked is what is stored. **Keep it** on a personal-info notice, a refused approval and the grown-up PIN all come back with the same `?art=`, so sorting out a check doesn't change the choice. Without `?art=`, the page starts from the choice stored at the last approval. Links rather than a checkbox, so the checks never disagree with the box.
- `getBookPreflight` lists the pages the spread would show (`originalArtPages`) whether or not it ran with it; `getBook` and `getBookForReading` return the stored choice (`originalArtSpread`).
- The flipbook preview shows the spread as last approved, or as `?art=` says; the web flipbook viewer shows it when the parent chose it, as the printed book has it. Both place it with print's boxes (`originalArtPageLayout`).

## Any change sends it back to review

`book.content_revision` counts changes to what the book prints. Triggers in `packages/db/migrations/0024_add_book_content_revision.sql` bump it, and move an `approved` book back to `review`, inside the changing statement itself, whichever code path makes the change (the editor, live co-editing, a suggestion taken, a future feature):

- the book's title;
- a page added, removed, moved, or its words, layout, picture or credits changed, or its words gaining or losing their AI label (migration 0047);
- the cover's words or pictures, added, changed or removed;
- the theme;
- image moderation hiding a picture the book shows, showing it again (SS-107), or noting it for the parent (SS-205);
- an AI version chosen, unchosen or removed while chosen;
- the printed credits (SS-92: only people credited on a page): a page's credits (above), a credited contributor pointing at someone else, or a credited child's nickname or age band. Adding someone to the book who has no page doesn't count;
- the printed AI credit ("polished with AI helpers" on the copyright page) turning on or off: the first Story Coach or Word Helper use logged on one of the book's pages, or the last one removed. More uses while it is already on don't count.

A save that changes nothing (the same words again), an AI version nobody chose, narration, story plans and suggestions waiting for a decision don't count. A `printed` book keeps its status. The story-text filters still send an approved book back to review when a save finds something (SS-106), as before.

## Screens

| Where | Who | What |
|---|---|---|
| Flipbook (`/books/<id>/flipbook`), under the book | The kid-mode child or the parent | **Send for approval** on a draft with pages. Otherwise it says where the book is: waiting for a grown-up, approved, or printed |
| Print checks (`/books/<id>/preview`), the **Grown-up approval** panel | The parent, with the grown-up PIN open | A draft: **Send for approval**. In review, once the words and the print checks pass: the **I've looked through all N pages** box and **Approve for print**, for the format being checked. Approved: says so, and that any change asks again |

The server actions are in `apps/web/lib/preview/approvalActions.ts` (`sendForApprovalAction`, `approveBookAction`). The actor comes from the session, never the form. `approveBookAction` refuses an unticked box before calling `approveBook`, and turns each refusal into a plain message. The E2E test is `apps/web/e2e/approval.spec.ts`.

Once approved (or printed), the book opens in the web flipbook viewer (`/books/<id>/read`, SS-102, [flipbook-viewer.md](flipbook-viewer.md)): **Read the book** under the flipbook and **Read it** on the family page. A change to the book takes it out of the viewer until it is approved again.

Once approved (or printed), the same page offers the parent a PDF of the book to download (SS-104, [book-pdf.md](book-pdf.md)). Any change to the book stops the old PDF downloading.

## Not covered yet

- **"Send back with a sticker"** (the Preview board's link under Approve) belongs with suggestions and stickers (SS-90). A parent who wants changes says so to the child for now; the book stays in review.
- **Choosing a format at approval.** The board's button reads "Approve and choose a format"; checkout (a later ticket) picks the format and runs the print checks again for it. Until then the parent approves the format the print checks show (`?trim=`, hardcover by default).
- **Who sent it, and when.** The board's header ("Mia sent this book for approval · Dec 12") needs the sender and time stored; they aren't yet.
