# Page version history (SS-76)

"Restore any page, so mistakes are never lost" (product plan §4, "Version history"). Every page keeps earlier versions of itself: its words, its layout and the child's drawing as they were. The child or the parent opens **Earlier versions of this page** under the page editor and taps **Go back to this one**.

Added 2026-12-17. Positions marked **interim** are **interim, pending attorney review**.

## When a version is saved

A version is the page as it was *before* a change, saved in the same D1 batch as the change (`pageSnapshotStatements`, `packages/db/src/access/pageVersions.ts`):

| Reason | When | Where |
|---|---|---|
| `edit` | A meaningful edit: the first save of an editing session (the page's last version is older than `pageVersionEditMinutes`, 10), or a save that removes most of the page's words, whenever it happens | `updatePageText` (the editor, live co-editing's write-back, a suggestion taken), `updatePageLayout`, `setPageDrawing` |
| `before_ai` | Right before an AI change: an AI version (Magic Polish) put in the book, or an AI draft of the page about to join the words or take their place (SS-238, SS-248) | `chooseAiVersion`, `keepPageVersion`, `recordDraftKept` |
| `before_restore` | Right before a restore, so going back can be undone from the same list, or before an author undoes AI-drafted words (SS-248) | `restorePageVersion`, `undoStoryDraftPage` |

- An empty page (no words, no drawing) isn't saved.
- A save that finds the page already saved exactly as it is (same words, layout and drawing, and the same AI label on its words) moves that version's time instead of adding a copy: `saved_at` is "when the page last looked like this".
- The drawing a version holds is the page's own drawing asset, kept rather than copied. `setPageDrawing` used to delete the drawing it replaced; now it keeps it when a version holds it, and still deletes a drawing replaced within the same session (no version holds it).
- Words typed in the live editing room (SS-121) reach D1 through `writeBackPageText` → `updatePageText`, so they are versioned the same way. The room's own Yjs snapshots (`bookRoomSnapshots`) are separate and still unread.

## Who may see and restore

| Action | Who | How |
|---|---|---|
| See a page's versions (`listPageVersions`) | Whoever may read the page (`page.read`): the family's parents and children, invited co-authors | Newest first, at most `pageVersionsPerPage` (20) |
| Restore one (`restorePageVersion`) | Whoever may change every part that would change, with the same actions as editing it (SS-87 roles): `page.write` for the words, `page.illustrate` for the picture, `page.update` for the layout | All or nothing. A co-author can't restore a page credited to a child; a child with only the illustrator role can't restore different words |

No new policy action: restoring is editing the page. Each version in the list says whether the actor may restore it (`canRestore`, worked out with `can()` from the same rules), so the button shows only where it works; the server checks again.

## What a restore does

One batch:

1. Saves the page as it is now (`before_restore`).
2. Puts back the version's words, layout and drawing, only if the page is still exactly what was checked (a racing save wins; the restore is refused with `page_changed`).
3. The picture is always the child's own drawing afterwards: any AI version chosen for the page is taken out of the book (it stays available in Magic Polish until its own retention period ends). AI versions are offered again, never pre-selected.
4. Credits: the restored words (or picture) go back to whoever was credited for them in that version; if that contributor row is gone, the current credit stays. Restoring never credits the person restoring.
5. The words go through the story-text filter (SS-106) like any save; the screen tells the child when a grown-up will check them.
6. The SS-96 triggers (migration 0024; 0047 adds the AI label of the page's words) bump `book.content_revision`, so restoring a page of an approved book sends it back to review ([approval.md](approval.md)).

7. The "AI helper" label and credit of drafted words go with them (`words_draft`, kept with each version): they come back with words AI drafted, and leave with the author's own (SS-248).

Nothing is deleted by a restore.

## Retention

Schedule row `page_versions` (`packages/policy/src/retention.ts`, direct notice `direct-notice-2026-12-interim-14`): each version is kept **90 days** after it was saved (`pageVersionDays`), and only the **20 most recent of each page** (`pageVersionsPerPage`). **[ATTORNEY] Interim, pending attorney review.**

- The nightly `page-versions` rule (`purgePageVersions`, `retention.purgeFamilyData`, workers/jobs) deletes due versions and, in the same batch, the earlier drawings no page, kept version, cover or AI version uses, queueing their R2 keys (`media_deletion`). It runs before `ai-versions`, which then deletes AI versions made from a drawing that went. Families on legal hold are skipped and counted.
- Versions cascade with the page, the book and the family. Deleting a version's drawing deletes the version.
- Deleting a child (`childDeletionStatements`: the parent's deletion, the withdrawal deletion, inactivity, the whole account) deletes every version on the child's pages or credited to the child, on any page, and the earlier drawings only those versions held (`drawingsLeftByVersions`): a drawing another version or page still holds stays.
- Removing someone's roles from a book (`setBookContributor`) deletes the versions credited to those roles, in the same batch and under the same conditions (refused while a page is credited to them; legal hold), with the drawings only they held (R2 keys queued for the nightly `deleted-media` rule). A version's credit would otherwise become empty, and a later deletion of that child couldn't find it.
- Between sweeps a busy page can hold a few more than 20; the list shows only the 20 most recent.

## Screen

`/books/[bookId]/pages/[number]`: a big **Earlier versions of this page** link under the editor opens `?history=1` (`components/editor/PageHistory.tsx`). Each version shows when and why, its words (with **Hear it**) and its drawing (a signed, short-lived URL per drawing, `lib/editor/versionView.ts`), framed in marigold as the child's own work. **Go back to this one** (`RestoreVersionButton`) locks the page's words and holds new drawing saves back (`holdDrawingSaves`), waits for the editor's unsaved words, drawing and layout to land (`flushPendingSaves`: the text editor, the drawing autosave and the layout save all register; the layout picker is locked with the words), stops without restoring if one of them failed (so that change isn't lost), restores through `restorePageVersionAction` (`lib/editor/versionActions.ts`), then reloads the page, at a new address each time (`at`), since an address that differs only by `#history` wouldn't load. If the restore fails, it releases the holds and says so in place, ready to try again. A save that failed (words, drawing, layout) waits to be sent again: the next flush retries it, and undoing back to what the server has clears it. A failed load of the saved picture is tried again by the next drawing save. The editor keeps the picture it opened on, under the drawing and in its preview, for the whole session: the page re-renders in place when the history opens, with a newer picture URL that already holds the session's strokes. Kid density: 56 px targets, icon plus words, read-aloud.

The UI mockups (epic SS-9, `project/Editor.dc.html`) have no version history board; the panel follows the Foundations board (kid density, marigold for the child's work, teal for actions).

## Open items

- **[ATTORNEY]** the 90-day and 20-version periods.
- The privacy dashboard's per-child overview doesn't list earlier versions; the JSON download (`exportChildData`) does (`earlierVersions`, the versions credited to that child, words and whether there was a drawing). The ZIP's drawings (SS-166) are the pages' current ones only.
- The book room's Yjs snapshots (SS-121) duplicate part of this for words; reading them, or dropping them in favour of this history, is a follow-up.
