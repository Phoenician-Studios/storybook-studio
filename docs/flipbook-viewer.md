# Web flipbook viewer with read-aloud (SS-102)

Product plan §5 Digital: a web flipbook of the finished book, with optional read-aloud by a computer voice. Added 2026-12-19. Positions marked **interim** are interim, pending attorney review **[ATTORNEY]**.

The viewer is `/books/<id>/read`. It is a child-facing screen (the `(editor)` route group), so every child-screen rule applies: no third-party requests, no likes, counts, comments or nudges, nothing that plays by itself.

**Read-aloud is switched off today.** Azure AI Speech text-to-speech (`azure-speech-tts`) is recorded unsigned and enabled nowhere ([word-helper-read-back.md](word-helper-read-back.md#the-speech-vendor-azure-ai-speech-text-to-speech)). The viewer shows no read-aloud control and nothing is sent anywhere. The code path is built and tested with fakes.

## Who can open it

| Who | Can |
|---|---|
| The family's parent | Read the family's approved books |
| A child of the family (kid mode) | Read the family's approved books, with VPC on record |
| An adult invited to the book (co-author) | Read that book once approved, as they already read it in the editor, while the family's VPC and `co_authors` consent stand |
| Staff, in a staff view (SS-190) | See what the viewed person would see, view-only; read-aloud is never offered or allowed |
| Another family, a signed-out visitor, staff outside a staff view, a job | Nothing: "not found", and the denial is audited |

This is `book.read`, the same rule as the flipbook preview: no new policy action. The actor is always the verified session (the kid-mode child first, else the parent), never the request.

**Not in this ticket: people outside the family with a private share link.** Share links are SS-103 and have their own consent (`share_links`), the grown-up PIN and the stricter release gate. They open their own page, `/share/<secret>`, which reuses the flipbook but not this route ([share-links.md](share-links.md)).

## Approved books only

The viewer shows a book's pages only while it is `approved` or `printed` (the parent approval gate, [approval.md](approval.md)). Checked on the server, on every load:

1. `getBookForReading` (`packages/db/src/access/bookReader.ts`, authorized as `book.read`) gives the status and the book's `content_revision`.
2. Not approved: the page shows where the book stands ("waiting for a grown-up") and a link to the flipbook preview. **No page, word or picture URL is read or sent.**
3. Approved: the pages and signed picture URLs are loaded, then `getBookForReading` is read again. If the book is no longer approved, or its revision changed while loading, nothing is shown.

Any change to what the book prints moves an approved book back to `review` inside the changing statement (the content-revision triggers, migration 0024), whichever code path changes it. So an edited book leaves the viewer at once, and comes back when a parent approves it again. The open viewer asks the server for fresh picture URLs before they expire (5 minutes), which runs the same check again.

The viewer doesn't apply the release gate's flag and staff-hold checks (the PDF and share links do, because there the book leaves the app). The family already sees its own book in the editor and the preview, and hiding it here would tell a family about a child-safety hold, which staff review must never do ([staff-review.md](staff-review.md)).

## What it shows

The SS-94 flipbook component (`components/preview/Flipbook.tsx`), fed by the same server view as the preview (`loadFlipbookView`): the printed pages in print order (`planInterior`, packages/book-layout), placed with the print renderer's boxes, with the "AI helper" label on AI pictures. Differences from the preview:

- **The press's blank padding pages at the end are left out** (as in the PDF, SS-104). Blank pages inside the book, which keep a spread on facing pages, stay.
- **The "Original art" spread** (SS-131, [approval.md](approval.md#the-original-art-spread-ss-131)) is in the book when the parent chose it at approval, as in print: the child's first drawings, captioned with their pages, with no AI label. A choice that changes while the pages load shows no pages, like a new revision.
- **No trim, bleed or safe-area guides**, and no "Send for approval".
- **Bigger pages**, and **one page at a time when the screen is narrow** (below 560 px of room: a phone held upright). Each page keeps its own side of the book. Turning the phone, or a wider window, goes back to two pages at the same place in the book.

Pictures are signed, short-lived `/media/<token>` URLs on our own origin, read as the session actor (`asset.read`). Pictures that moderation hides are hidden here as everywhere. Author photos don't exist yet (SS-91); the viewer shows none.

| Screen | Layout |
|---|---|
| Desktop, tablet (either way up), phone on its side | Two pages side by side, scaled to fit, up to 440 px a page; the CSS 3D page turn |
| Phone held upright | One page at a time, the full width; pages change at once |

### Accessibility

- Page turning without a pointer: the flipbook is one tab stop; arrow keys, Home and End turn the pages. Previous and Next are 52 px buttons.
- Reduced motion: no page-turn animation when the device asks for less motion (or can't say). One-page mode never animates.
- The page count ("Pages 4–5 of 24") is a live status; each page is a labelled group; pictures have alt text; AI pictures say so.
- Read-aloud buttons are 56 px, icon and words, with the state in words and announced.

## Read-aloud ("Hear page N")

Optional, per page, and never automatic. Under the book, each open story page that has words gets one button (a spread is one page: "Hear pages 2–3"). It reuses read-back (SS-78) end to end: the same button component, the same endpoint (`POST /api/pages/<pageId>/read-back`, same origin, no body), the same AI client, vendor gates, real-time-only synthesis, moderation of the spoken words, quota, AI-use log row (feature `read_aloud`) and "Computer voice" label. See [word-helper-read-back.md](word-helper-read-back.md#read-back-hear-my-page). Nothing new is sent to the vendor, and **nothing is stored**: the audio is in the Worker's memory for one request and the tab's memory until it has played. Turning the page stops the voice.

A read-aloud log row doesn't count towards the "polished with AI helpers" credit, so listening never sends an approved book back to review.

### Who is offered it, and whose settings govern it

| Question | Answer | Where |
|---|---|---|
| Who may ask | Only someone who may change that page (`aiAccess.read`, `aiQuota.consume`, `aiUse.record`): the family's parent, a child who works on the book, a co-author on their own page | `listReadAloudPages` for showing the button; the endpoint on every tap |
| Whose AI level | The lowest of the acting child, every child credited on the page and every child contributor on the book (plan §10 item 9). Light or Full | `getAiLevelForPage`, then the AI client |
| Whose consent | The book's family: VPC and the **AI helpers** toggle (`ai_features`) | The policy, on every step |
| Switches | A signed and allowlisted speech vendor, `ai-helpers`, `ai-read-aloud` | `aiHelperOpenFor` for showing the button; the AI client on every call |
| A staff view | Never | `staffViewActions` excludes all three actions |

So a **family member who may read the book but doesn't work on it** (a sibling) can open the viewer and is not offered read-aloud. That keeps SS-78's rule as it is; widening it is an open decision below. Hiding the button is only that: every tap is authorized again on the server.

The viewer's check uses `can` (no audit row), so opening a book as someone who may read it but not use AI on it isn't logged as a denied attempt. A denied tap on the endpoint is audited as before.

### Consent and notice

No notice text, toggle or notice version changed. The `ai_features` disclosure already names text-to-speech and read-back, and the viewer sends the speech vendor nothing that read-back in the editor doesn't: the same page's saved words, for the same people. *(Interim. Open: the notice names AI providers by category, not by company; counsel's call.)* **[ATTORNEY]**

## Tracking

No third-party request, script, font, pixel or SDK. The viewer is in the `(editor)` route group, so the strict CSP, the static check and the E2E network audit cover it ([network-audit.md](network-audit.md)); the audit loads it before approval, after approval at desktop width and at phone width. No engagement nudges, view counts, likes or comments. No new analytics event.

## Open decisions

For a person to settle; none blocks the family viewer as built.

1. **Read-aloud for listeners who don't work on the book.** A sibling, or a parent's invited co-author on a child's page, can read an approved book but isn't offered read-aloud, because the AI actions are tied to changing the page. Offering it to every family reader needs a product decision (a new policy action for listening, at the same lowest-AI-level rule) and an update to SS-78's rule.
2. **Share-link recipients (SS-103).** Whether someone outside the family with a private link gets read-aloud at all. Sending a child's story text to the speech vendor for an outside listener is a disclosure question: whose AI level applies, whether `ai_features` plus `share_links` covers it or it needs its own notice wording, and how the AI-use log names a listener with no account. **[ATTORNEY]** Until decided, read-aloud needs a family session, and the shared copy (SS-103, built 2026-12-22) doesn't offer it.
3. **Co-authors in the viewer.** An invited adult can read the approved book here, as in the editor. If the viewer should be family-only, that is a one-line policy decision.
4. **Flag and staff holds.** The viewer doesn't hide an approved book that staff are reviewing (see above). Share links must.

## Not designed

The Preview board shows the flipbook inside the approval screen with a "Play Mia's narration" button (recorded narration, Phase 2). There is no board for the viewer itself. Built from the Foundations board's components and in need of a design pass:

- The viewer page: the title, the flipbook, the "Hear page N" buttons under it with the "Computer voice" label and their loading, playing ("Stop") and unavailable states.
- One page at a time on a phone.
- The "not ready to read yet" state.
- The entry points: **Read the book** under the flipbook preview and **Read it** on the family page, for approved and printed books. The kid home has no bookshelf yet (the Dashboard board's bookshelf is a later ticket), so a child reaches the viewer from the preview.

## Not covered yet

- **The keepsake pages** ("About the Author", copyright) show the preview's placeholder lines, as in SS-94: the flipbook doesn't fill them from the credits yet. Print and the PDF do.
- **The cover.** The flipbook starts at page 1; the cover designer's front and back aren't in it yet.
- **The format.** Hardcover pages until checkout stores a format, as in the preview.
- **Recorded narration** (Phase 2, SS-19) and the animated flipbook.

## Tests

`packages/db/test/access/bookReader.authz.test.ts` (approved and printed only, a change sends the book back, allowed, denied, cross-family, staff view, who is offered read-aloud and that asking writes no audit row), `apps/web/app/(editor)/books/[bookId]/read/page.authz.test.tsx` (the route: allowed, not approved, changed while loading, read-aloud offered or not, denied, cross-family), `components/viewer/BookReader.test.tsx`, the one-page tests in `components/preview/Flipbook.test.tsx`, `components/editor/ReadBackButton.test.tsx`, and `e2e/child-network-audit.spec.ts`. Synthetic data only; test "audio" is a few bytes, never a voice.
