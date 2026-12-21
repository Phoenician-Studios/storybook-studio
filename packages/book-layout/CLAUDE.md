# packages/book-layout/CLAUDE.md

Page geometry for every book: trim sizes, bleed, safe area and the four page layouts, plus themes (fonts, colors, page borders) and the generated keepsake pages (About the Author, copyright). The editor, the preview (SS-94) and the print renderer (SS-97) all read their boxes from here, so the preview matches print. The root `CLAUDE.md` rules apply here in full.

## Rules for this package

- **Pure TypeScript, no DOM, no I/O.** It must run in the browser, in Workers and in tests alike.
- **Inches everywhere**, origin at the top-left corner of the bleed edge. Convert to pixels only at the edge, with `inchesToPixels` or `boxToPixels`.
- **Ids match the D1 enums**: `trimIds` matches `printProducts`, `layoutIds` matches `pageLayouts` and `storyPageCounts` matches `storyPageCounts` in `packages/db/src/schema/enums.ts` (tested). Change both together.
- **Page counts** (`pageCounts.ts`, SS-70): the outline lengths and the 24 to 32 printed pages (product plan §5), with the keepsake pages and the blank pages needed to reach the minimum. Preflight (SS-95) checks against the same numbers.
- **Print spec and plan** (SS-97): `printSpec.ts` is the typed, swappable spec per product (trim, 300 DPI, bleed, safe area, page limits, spine per page, hardcover wrap; INTERIM until the vendor is chosen, SS-99) and `coverGeometry`; `printPlan.ts` (`planInterior`) is the printed page order (story pages, a spread as two halves, keepsakes, blanks to the minimum and an even count). The print renderer uses both; the flipbook preview (SS-94) must page through `planInterior` too, so they match page for page. `assertSpecMatchesLayout` fails if a spec disagrees with `trim.ts`.
- **The "Original art" spread** (SS-131): `originalArt.ts` lays out the kept originals of the pages that print an AI version (a words-only page prints no picture, `layoutHasPicture`, so it has none), on two facing pages after the story and before the keepsake pages: the heading on the left page, then each drawing fitted whole (never cropped) into a grid cell in the safe area, captioned "Page N", with no AI label (they are the child's own work). `planInterior(pages, spec, { originalArt: n })` adds the spread (with an alignment blank so it opens on a left page) and counts it towards the page limits; preflight checks each drawing at its cell's size (`containedDpi`) and marks those issues `part: "original_art"`. The grown-up chooses it at approval; the book stores the choice.
- Text boxes always sit inside one page's safe area, never across a spread's gutter. The tests check this for every trim and layout; keep them passing when you add one.
- Changing a size or margin changes printed books. Check it against the print vendor's spec and say so in the PR.
- **Preflight** (SS-95): `preflight.ts` (`preflightBook`) holds the print checks as pure functions over the layout model: page count (`planInterior`), each picture's resolution at its placed size (`placedDpi`; a whole-page drawing against the bleed box, an AI version or the front cover fitted to its box), words inside the safe area and printed at all, and empty story pages. Each issue is `blocking` or a `warning` (`BLOCKING_DPI` is interim). `preflightMessages.ts` words each issue for kids and for parents; `imageSize.ts` reads a picture's size from its header. The print-checks screen (`getBookPreflight`) and the print job (`workers/jobs/src/print/layoutChecks.ts`) run the same function.
- **Spine text** (SS-91): `spineTextFits` (`printSpec.ts`) decides whether the spine carries the title, for the cover designer and the print renderer alike. Interim, like the rest of the spec. `coverText.ts` holds what the cover designer and the print renderer share about cover text: `backCoverText` (the blurb, then the dedication; decided: no separate dedication page), `coverTitleBox`, `coverBylineBox` (the book credit under the title, SS-92: its words only ever from `bookCreditLine`) and `COVER_TYPE` (sizes in inches). `printFontWeights` (`themes.ts`) are the weights both use.
- **Themes** use only fonts under a license that allows print embedding (OFL), and their cover text must meet 4.5:1 contrast (tested). Every theme needs a vendor print test before launch (SS-44). Nine so far (four added in SS-133). A book stores its theme ID, so never rename or remove one; add new ones at the end (tested).
- **Keepsake pages** show a child by nickname and age band only. `ChildAuthor` has no other fields on purpose: don't add any.

## Commands (run from the repo root)

| Task | Command |
|---|---|
| Tests | `npm test` |
| Lint / typecheck | `npm run lint` / `npm run typecheck` |
