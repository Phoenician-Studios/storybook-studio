# PDF download of approved books (SS-104)

A parent can download a screen PDF of an approved book (product plan §5 Digital; §7 Media storage). It is the family's private copy, for reading on a screen and keeping. Children and invited co-authors can't make, see or download it.

## Who can do what

| Who | Can |
|---|---|
| The family's parent, with the grown-up PIN open and VPC on record | Ask for the PDF, see when it's ready, download it (`book.downloadPdf`) |
| A child (kid mode), an invited co-author, another family, staff | Nothing: every step is denied by the policy and logged as a denial |
| The print job (`print` system actor) | Render it (`printJob.render`, only while the family has VPC) |
| The retention job | Delete it (`retention.purgeBookPdfs`) |

Kid mode has no parent actor (`currentParent()` is null), so a child on the parent's device gets the sign-in redirect from every PDF route, and the data layer would deny a child actor anyway. No child screen links to the PDF.

## Which books

Only a book that may leave the app now, checked in SQL every time (asking, rendering, storing, signing the link, downloading):

- `approved` or `printed` (the approval gate, [approval.md](approval.md));
- no staff review hold, and no open flag that holds a private print (as `approveBook`: a personal-information flag the parent kept for their private copy doesn't hold it, SS-173);
- **the same content revision** as when the parent asked. Any change to the book bumps `book.content_revision` and sends it back to review, so the old PDF stops downloading at once and is deleted within the hour.

A legal hold doesn't stop it: nothing visible changes for a family on hold (interim legal position SS-109). A held family's PDFs are kept, not deleted, until the hold ends, like every other deletion.

## Flow

1. **Ask.** On the book's print checks (`/books/<id>/preview`, behind the grown-up PIN), the approved book shows **Download a PDF**. **Make a PDF** posts to `POST /books/<id>/pdf` (same origin only). `requestBookPdf` authorizes, checks the gate, and in one batch replaces the book's earlier PDFs, inserts a `book_pdf` row (`queued`, at the current revision; the gate is re-checked in the INSERT) and an `audit_log` row (`book.pdf_requested`, IDs and the revision only). A PDF already being made, or ready, for this revision is reused. At most 10 per family in 24 hours (`bookPdfRequestsPerDay`; Browser Rendering is scarce). The route then sends `print-render.book-pdf` (`bookPdfId` only) on the print-render queue. If the message can't be sent (no queue binding, or the send fails), the route marks that PDF failed at once (`abandonBookPdf`), so the parent sees it failed and can ask again.
2. **Render.** The jobs Worker (`workers/jobs/src/handlers/book-pdf.ts`) runs `startBookPdfRender` (gate again), lays the book out with `buildScreenDocument` (`src/print/screen.ts`) and renders it in one Browser Rendering session. A light preflight checks page count, page size and embedded fonts; words that don't fit or a picture that didn't decode fail it. `saveBookPdf` writes the file to R2 under `export/<uuid>` and marks the row `ready`, re-checking the gate in the same UPDATE; if the book changed meanwhile, the file is deleted again. A failure marks the row `failed` and alerts; a queued row not rendered within 15 minutes also counts as failed, so the parent can ask again.
3. **Download.** While it renders, the panel refreshes itself (`RefreshWhilePreparing`). Once ready, **Download PDF** links to `GET /books/<id>/pdf`, which signs a fresh 5-minute `book_pdf` token (`getBookPdf`) and redirects to `/books/<id>/pdf/<token>`. That route (`readBookPdf`) needs the token **and** the family's signed-in parent with the grown-up PIN, and re-checks the gate and the revision. The file name is `storybook-<date>.pdf`: no title or names. The PDF can be downloaded again until it expires.

## What the PDF is

The same pages as the printed book and the flipbook preview, built from the same code (`packages/book-layout`, `workers/jobs/src/print/html.ts`), at the 8.5 × 8.5 in square trim:

- each page is the trimmed page: no bleed, no hardcover wrap;
- the front cover first and the back cover last, each its own page (no spine);
- the press's blank padding pages left out;
- the AI labels on AI pictures, the credits from page credits (children by nickname and age band, grown-ups as "A grown-up") and the keepsake pages ("About the authors", the copyright page with "polished with AI helpers" when AI helped) exactly as in print;
- our logo at the foot of the copyright page (SS-223), as in print. The covers carry no logo.

Pictures are embedded as stored; they aren't downscaled yet.

## Storage and deletion

| What | Where |
|---|---|
| The row | `book_pdf` (`packages/db/src/schema/bookPdf.ts`): IDs, revision, status, R2 key, size, times. No title, names or content |
| The file | R2, `export/<uuid>`. Only a `book_pdf` token can name it; an asset token can't (see [media-storage.md](media-storage.md)) |
| Lifetime | At most 24 hours (`retentionPeriods.bookPdfHours`; retention schedule row `book_pdfs`). Expires 23 hours after it was made; the hourly clean-up (`purgeBookPdfs`, run with the ZIP clean-up in `handlers/data-export-cron.ts` and in the nightly sweep) deletes expired, failed and out-of-date PDFs, object first |
| With the book, a child or the family | The rows cascade. A trigger (`book_pdf_queue_media_on_delete`, migration 0026) queues each deleted row's R2 key in `media_deletion` (`book-pdf:<id>`), however the row goes; the nightly media purge deletes what's left |

**Interim, pending attorney review [ATTORNEY]**: the 24 hours, the 10-a-day limit, and treating the parent's own download as a private copy rather than a disclosure (the interim positions have no row for it; SS-115 lists the print PDF only).

## Not covered yet

- **Smaller files.** Pictures go in at their stored resolution (300 DPI drawings). Downscaling for screens would need image processing in the Worker.
- **Other formats.** The screen PDF uses the square hardcover's trim; the softcover's 8 × 8 in isn't offered.
- **A provenance manifest (C2PA)** for AI pictures is an open item for print too (interim legal position SS-117); the visible labels are in place.
- **The flipbook, the web flipbook viewer (SS-102) and the family bookshelf** don't link to the PDF; it's on the parent's print checks only.
