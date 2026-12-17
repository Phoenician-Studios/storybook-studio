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
3. **Nothing changed while it checked.** `approveBook` reads the book's `content_revision` right after authorizing, before any check runs, and the write requires it to be unchanged, and re-checks in SQL that no holding flag or review hold appeared.

Each refusal is a typed error the screen can show: `InvalidInputError("status")` (not in review), `BookNeedsReviewError` (the release check, with the safe `check`), `BookNotPrintReadyError` (the print checks, with codes and page numbers) and `BookChangedError` (check again).

The approval is written to `audit_log` in the same batch: action `book.approve`, the book's ID, the parent's ID, and in `metadata` the format checked and the content revision. Never the book's words, title or pictures. Approving an approved book again changes nothing and adds no row.

## Any change sends it back to review

`book.content_revision` counts changes to what the book prints. Triggers in `packages/db/migrations/0024_add_book_content_revision.sql` bump it, and move an `approved` book back to `review`, inside the changing statement itself, whichever code path makes the change (the editor, live co-editing, a suggestion taken, a future feature):

- the book's title;
- a page added, removed, moved, or its words, layout, picture or credits changed;
- the cover's words or pictures, added, changed or removed;
- the theme;
- an AI version chosen, unchosen or removed while chosen;
- the printed credits (SS-92: only people credited on a page): a page's credits (above), a credited contributor pointing at someone else, or a credited child's nickname or age band. Adding someone to the book who has no page doesn't count;
- the printed AI credit ("polished with AI helpers" on the copyright page) turning on or off: the first Story Coach or Word Helper use logged on one of the book's pages, or the last one removed. More uses while it is already on don't count.

A save that changes nothing (the same words again), an AI version nobody chose, narration, story plans and suggestions waiting for a decision don't count. A `printed` book keeps its status. The story-text filters still send an approved book back to review when a save finds something (SS-106), as before.

## Not covered yet

- **Screens.** The approval panel on the preview page (the "I've looked through all the pages" box, the PIN and "Approve") and "Send for approval" in the editor come in the follow-up PR for SS-96.
