# Story-text filters (SS-106)

Text filters catch profanity and personal information (addresses, phone numbers, emails, full names, schools) in a book's own words. They use the same local checks as AI output moderation (SS-159, `@storybook-studio/text-scan`): no vendor, no AI. For a child with AI set to Off, this is the whole abuse check (keyword-only, interim legal positions SS-109).

Interim, pending attorney review. **[ATTORNEY]**

## What is scanned, and when

| Text | Saved by | Flag field |
|---|---|---|
| Page text | `updatePageText` | `page_text` (with the page) |
| Book title | `updateBookTitle` | `book_title` |
| Cover title, back-cover blurb, dedication | `updateCoverText` | `cover_title`, `back_blurb`, `dedication` |
| A suggestion an adult leaves on a page | `screenSuggestionText`, called by the suggestion feature before it saves | `suggestion` (with the page) |

Everything is scanned again in the release gate (`checkBookForRelease`) before a book is approved for print, shared or published. That also catches text written before the filter existed.

## What happens on a finding

| Rule | Why |
|---|---|
| The text is saved exactly as written. Nothing is masked, changed or refused | The child's work stays the child's (CLAUDE.md) |
| A `moderation_flag` row (source `text_filter`): family, book, page, field, category, time. Never the text or the match | No child content in `moderation_flag` |
| One open flag per field and category; saving again doesn't add rows | |
| Story text flags at **medium** severity and above. AI output flags at any severity | Everyday low-tier words ("stupid", "hell", "i love you") shouldn't hold a book |
| Personal information shows the child a gentle prompt (icon, short read-aloud text, OK). Other findings are silent | A pop-up triggered by what a child wrote could tip off an abuser (SS-109) |
| Profanity flags clear when a later save of that field no longer has them (`resolved_by = system:text_rescan`). Personal-information flags don't: only a reviewer clears them (SS-110, open product decision, interim, pending attorney review) | Nothing left to review for profanity; for personal information a person checks the book before it is printed or shared, so a parent can't clear the flag by editing |
| Every other category stays open for a person, even after the words are removed | Removing a disclosure doesn't undo it (SS-109) |
| An open flag on a field sends an `approved` book back to `review` (a finding a reviewer already decided doesn't) | A print order can't use an approval given before the flag |
| A reviewer's decision (resolved or dismissed) is kept while that field's words are unchanged since it was made, on saves and at the gate alike. Changing the field's words flags again. Each field has its own text timestamp, so editing the dedication doesn't undo a decision on the cover title | A reviewed false positive can pass; new words get a new check |
| A gate re-scan applies only while the stored text is still what it read (checked in SQL). A save in between scans and flags its own text | A stale read can't clear or add flags |

## The release gate

`checkBookForRelease(ctx, bookId, action)` is authorized as the release action itself: `book.approve`, `book.createShareLink` or `book.publishToGallery`, all behind the grown-up PIN. It re-scans the book, records new flags, then clears the book only if it has **no open flag** of any source except `ai_output`. An AI-output flag is about an output that was dropped and never reached the book.

What the parent is told (`ReleaseCheck`):

- `personalInfo`: where personal information was found (field and page position), so they can look at those pages;
- `otherReview`: true if anything else holds the book. The category is never shown to the family.

`approveBook` uses the gate and marks the book `approved`. The write re-checks in SQL that no open flag appeared in between. Share links, the gallery and checkout must call `checkBookForRelease` with their own action, and refuse unless it clears.

The admin review queue (SS-110, [staff-review.md](staff-review.md)) resolves flags: approve or block (`status` → `resolved`, with the decision). The gate then stops counting an approved flag. A block, and the retention backstop, put a review hold on the book (`book.review_hold`), which the gate also refuses until a reviewer clears it. A reviewer's change request keeps the flag open and lists its field and page in `changesRequested`.

## Retention and deletion

No new data is stored: the scanned text stays in the page or cover row it came from. Flags follow the `moderation_flags` row in `packages/policy/src/retention.ts` (12 months after resolution; SS-115 adds the backstop for flags never resolved). They are deleted with their page, book or family by foreign-key cascade.

## Open items

- Masking personal information in public copies (share links, gallery), as the content policy asks (SS-111 item 6), belongs with those features.
- Whether a parent may clear a personal-information flag for a private printed copy ("Keep it" on the mockups' approval screen) is a product decision. Settled for now the safest way (SS-110): a parent can't, not even by taking the words out; only a reviewer clears it. Open product decision, interim, pending attorney review.
