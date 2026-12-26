# The two skins: kid and grown-up (SS-185)

The app has one set of design tokens (`apps/web/app/globals.css`) and two looks. The look is chosen by the `data-route-group` attribute each route group's layout already sets, so the screen changes when the device passes between a grown-up and a child.

> **The UI mockups show both skins (updated in SS-193).** The Foundations board has the kid look and the grown-up look, and the parent, account, checkout, settings, staff, landing and waitlist boards are drawn in the grown-up look. Two boards still show the old style: board 1 (the old launch landing page) and board 9 (the approval panel inside the kid flow). Where a board and this page disagree on a parent, account, marketing or staff screen, this page wins: don't build the rounded, bold, coloured-outline style there, and raise the difference. Kid and editor screens follow the mockups.

## Which route group gets which skin

| Route group (`data-route-group`) | Skin |
|---|---|
| `kids` (`app/(kids)`), `editor` (`app/(editor)`) | Kid, except the parent-facing screens below |
| `parent` (`app/(parent)`) | Grown-up, made warmer (SS-220, below) |
| `account` (`app/(account)`), `marketing` (`app/(marketing)`) | Grown-up |
| `staff` (`app/(staff)`), `admin` (`app/(admin)`) | Grown-up |
| Anything outside a group (the root 404) | Kid values, the default |

Parent-facing screens that live inside the kids group get the grown-up skin one screen at a time, with `data-skin="grown-up"`; see the next section.

## Parent-facing screens in the kids group (SS-187)

Some screens in `app/(kids)` are the parent's own steps, not the child's. They wear the grown-up skin inside the kid layout, and the look changes to the kid one when the child is choosing their profile. That change of look is what tells both of them the device has changed hands.

**The rule.** A screen in the kids group is parent-facing when the parent is the one acting on it: they are the signed-in person taking a step before kid mode starts, or they are typing the grown-up PIN. Everything a child reads or taps is kid-facing, including a screen that tells the child to fetch a grown-up. If a screen is read by both, it keeps the kid look until someone decides otherwise; don't guess.

| Screen | Who it is for | Skin |
|---|---|---|
| `/kids`, parent signed in, kid mode off: "Hand this device to your child" | Parent | Grown-up |
| `/kids/grown-up`: "Grown-ups only", the grown-up PIN that leaves kid mode | Parent | Grown-up |
| `/kids`, signed out: "Ask a grown-up to sign in" | Child | Kid |
| `/kids`, kid mode on: the profile picker and the picture pad, with its "I’m a grown-up" link | Child | Kid |
| `/kids/home`: the child's home, and its "Ask a grown-up to help" fallback | Child | Kid |

**How.** Wrap the screen in `GrownUpScreen` (`apps/web/components/grownUp/GrownUpScreen.tsx`). It renders `<div data-skin="grown-up">` with the grown-up header (the wordmark only: no links out of kid mode) and the system font. `[data-skin="grown-up"]` is one more selector on the grown-up rule in `globals.css`, so a scoped screen gets exactly the variables, white ground and ink text the grown-up route groups get. The group's layout doesn't change and still carries `data-route-group="kids"` with the kid values, so kid screens render exactly as before. Build the screen from `components/ui` like any grown-up screen.

**Target sizes.** The parent's controls on these screens use the grown-up control height (44 px). Anything a child may need to tap stays 48 × 48 px or more: on "Grown-ups only" that is **Back**, the way out for a child who tapped "I’m a grown-up" by mistake. Use `childReachableClass` from `GrownUpScreen.tsx` for it (the secondary button's look at 48 px).

Don't put `data-skin` on a layout, on a screen a child reads, or anywhere in the editor group.

## What each skin looks like

| | Kid | Grown-up |
|---|---|---|
| Ground | Paper-kid `#FFF4E2` | White; cream (`paper`) only as a small accent, except on the parent pages (SS-220) |
| Corners | 16 px cards and buttons, 12 px fields | 8 px everywhere; 16 px cards on the parent pages |
| Borders | 2 px, coloured outlines allowed | 1 px `line`; no coloured outlines on cards |
| Type | Fredoka for story text, bold labels | Headings semibold, body regular, labels and buttons semibold |
| Colour | Teal, coral and marigold | Teal is the one action colour. Marigold only marks the child's own work (SS-86), violet only AI |
| Controls | 48 px or taller (kid targets are 56 px and up) | 44 px tall (WCAG 2.2 asks for 24 px) |
| Focus outline | Marigold, 3 px | Ink, 3 px |
| Field borders | `field` `#D8CCB6`, 2 px | `#8A8372`, 1 px (3.8:1 on white) |

## The skin variables

The kid values are the defaults (`@theme static` and `:root` in `globals.css`); one rule for the grown-up route groups overrides them. Use the utility, not a fixed value, in any component a grown-up screen shows.

| Variable | Utility | Kid | Grown-up |
|---|---|---|---|
| `--radius-card` | `rounded-card` | 1rem | 0.5rem |
| `--radius-control` (buttons) | `rounded-control` | 1rem | 0.5rem |
| `--radius-field` (inputs) | `rounded-field` | 0.75rem | 0.5rem |
| `--border-card` (cards and outlined controls) | `border-card` | 2px | 1px |
| `--spacing-control` | `min-h-control`, `h-control` | 3rem | 2.75rem |
| `--font-weight-strong` | `font-strong` | 700 | 600 |
| `--color-ground` | `bg-ground` | `#fff4e2` | `#ffffff` |
| `--color-focus` | `outline-focus` | marigold | ink |
| `--color-field` (an existing token) | `border-field` | `#d8ccb6` | `#8a8372` |

## Rules

- **A component used by both skins reads the variables; it never forks.** `PinInput` and `SignOutButton` are shared today: on a kid screen they render exactly as before.
- **Grown-up screens:** `rounded-card` / `rounded-control` / `rounded-field`, `border-card border-line` on cards, `font-strong` for labels, buttons and links, `min-h-control` on controls, `focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-focus`. Primary buttons are teal with white text; secondary ones are white with a 1 px ink border. No `rounded-2xl`, `border-2`, `font-bold` or `min-h-12`, and no marigold or coral for decoration (except on the parent pages, below).
- **Kid and editor screens don't change with this.** They keep their own classes (`rounded-2xl`, `min-h-14`, `font-bold` and so on). The staff-view banner (`components/staffView/StaffViewBanner.tsx`) looks the same in every group: it sits on the family's own screens, kid ones included, so it keeps fixed sizes (a 48 px Exit button, 2 px ink border) and the `staff-view` yellow instead of the skin utilities, and never changes with the screen under it.
- **A new route group** must be added to the grown-up rule in `globals.css` (and to `app/skins.test.ts`) if it is for grown-ups. A child-facing group needs nothing: it gets the kid values.
- The marketing pages add a serif and the sample-shelf colours on top of the grown-up skin; see the next section.

## The parent pages (SS-220)

Owner decision, 2026-12-23: the parent pages were too plain and should feel warm and inviting. They keep the grown-up skin (controls, borders, weights, fields, focus outline) and add a warmer look on top. It is not a third skin: one more rule in `globals.css`, scoped to `[data-route-group="parent"]`, changes three variables, and `h1` and `h2` there use the serif. The older mockup boards show the plainer look; on a parent page this section wins.

| Variable | Grown-up | Parent |
|---|---|---|
| `--color-ground` | `#ffffff` | `#fff9f0` (`paper`); cards stay white on it |
| `--radius-card` | 0.5rem | 1rem. Buttons and fields stay 0.5rem |
| `--font-display` | not set | Newsreader, self-hosted, imported by the parent layout |

- **Every parent page opens with `PageHero`** (`components/parent/PageHero.tsx`): a coloured banner with the page's title, a friendly sentence or two on what the page is for, and a drawing (`HeroArt`, our own shapes; decoration, hidden when the banner is narrow).
- **Soft grounds** (`marigold-soft`, `teal-soft`, `cover-rose`, `cover-sky`) are for banners and the panels in `HowItWorks` and `StorySparks`, always with `ink` text. Marigold and coral may decorate these pages. They never fill a button: teal stays the one action colour, and violet stays AI only.
- **Copy** is warm and says plainly what happens. It never hurries a parent, counts streaks, compares children or sells an AI level. Legal text (the direct notice, the consent sentence, what a deletion removes) is not rewritten for tone.
- **AI levels** are always shown with everything they include and leave out: `AiLevelDetails`, from `lib/children/aiHelp.ts`. See [child-profiles.md](child-profiles.md).

Account, staff and kids-group grown-up screens keep the plain grown-up look.

## The marketing pages (SS-45)

The landing page and the waitlist pages are design B, "a real publisher for young authors" (SS-188): the grown-up skin, plus a serif for headings and the wordmark, hairline rules in ink and `line`, and cream and marigold only on the shelf of sample books (the mark of the child's own work). It is not a third skin and not a fork: one more rule in `globals.css`, scoped to `[data-route-group="marketing"]`, adds a few variables, and the pages are built from `components/ui` and the skin utilities like any grown-up screen.

| Variable | Use it with | Value | For |
|---|---|---|---|
| `--font-display` | `font-display` (also sets weight 500 and tight tracking) | Newsreader, then Georgia | Headings, the wordmark, the big step numbers. Outside the marketing and parent groups the utility falls back to the inherited font |
| `--marketing-book-page` | `bg-(--marketing-book-page)` | `#fffdf7` | The paper of the sample books |
| `--marketing-book-edge`, `--marketing-book-spine` | `border-(--…)` | `#d9cdb4`, `#cdbf9f` | Their edges and spine |

- Newsreader is SIL OFL 1.1, self-hosted from npm (`@fontsource-variable/newsreader`, imported by the marketing and parent layouts); the licence is `apps/web/public/licenses/newsreader-OFL.txt`. No font service is called. Body text stays the system font.
- The waitlist's form card and state cards have a 1 px **ink** border (`stateCardClass`), the one place a card's border isn't `line`: it marks the page's single form.
- Teal stays the one action colour; marigold appears only on the shelf ("Words and pictures by the authors") and its bottom rule.
- Shared pieces are in `apps/web/components/marketing/` (`MarketingShell`, `SampleShelf`, `WaitlistForm`). See [waitlist.md](waitlist.md).

## Semantic colours (SS-186)

Colours with a meaning, in `@theme` in `globals.css`. They are the same in both skins.

| Token | Utility | Value | For |
|---|---|---|---|
| `--color-danger` | `bg-danger`, `text-danger` | `#b3261e` | The filled button of an action that deletes or withdraws something; the icon of a blocking problem |
| `--color-danger-dark` | `bg-danger-dark`, `text-danger-dark` | `#8c1d18` | That button on hover; the heading of a destructive section |
| `--color-danger-soft` | `bg-danger-soft` | `#fbe9e7` | The ground of a danger notice |
| `--color-warning` | `text-warning` | `#8a5a00` | The icon of something to look at before going on |
| `--color-warning-soft` | `bg-warning-soft` | `#fff1d6` | The ground of a warning notice |
| `--color-field` (per skin, above) | `border-field` | | The border of every input and select. This is the ticket's "input border" token: there is no second one |
| `--color-error` | `text-error` | `#b8432a` | Form messages (`role="alert"` text) |
| `--color-staff-view` | `bg-staff-view` | `#ffd400` | The staff view only (SS-190): the ground of its banner and of the "a staff view is open" notice on `/admin/view-as`. Ink on it is 10:1. No family screen uses it |

Warning has its own amber so that marigold stays the mark of the child's own work.

## Shared components (SS-186)

`apps/web/components/ui/`. Each one reads the skin variables, so it takes the look of the route group it is shown in. Grown-up screens use these instead of repeating the classes.

| Component | What it is |
|---|---|
| `Card` | A white panel: `rounded-card border-card border-line`. `as` (`section`, `div`, `li`), `padding` (`sm`, `md`, `lg`), `gap`. A `section` needs `aria-labelledby` |
| `CollapsibleCard` | A `Card` that opens and closes from its heading (SS-225), a native `<details>` that starts closed. Pass `open` when the parent was sent to that section |
| `Button` | A real `<button>`; `type` is required. `variant`: `primary` (filled teal), `secondary` (white, 1 px ink border), `quiet` (teal text, no border), `danger` (filled danger) |
| `ButtonLink` | A real `<a>` that looks like a button, for a download |
| `BackLink` | The way back at the top of a page (SS-216): an arrow and where it goes ("Back to your bookshelf") |
| `TextLink` | A text link (`next/link`); `textLinkClass` for a plain `<a>` |
| `Notice` | A short message in a box. `tone`: `neutral`, `info`, `warning`, `danger`; pass the `role` (`status` or `alert`) it had |

**Feedback (SS-216).** Everything you can press shows a pointer (one base rule in `globals.css`, both skins), and `Button`, `ButtonLink` and `TextLink` change on hover. Buttons also move 1 px when pressed. Movement and transitions are off with reduced motion.

**Toasts (SS-241).** Owner decision, 2026-12-26: a short message about something that just happened is a toast, in every signed-in area (parent, editor, kids, staff review), in that screen's skin. `Toaster` (`components/toast/`) sits in those layouts.

| Use | For |
|---|---|
| A toast | "Saved.", "That book is deleted.", "Turn passed!", and a failure that only needs another try |
| The page (`Notice`, or `role="alert"` text) | An error beside its form or field, a refusal that says what to fix, progress, a lasting state, the quiet autosave line, and what a person must read slowly: consent withdrawn, data deleted, words a grown-up will check |

From a client component call `showToast({ message, tone, topic })` (`lib/toast.ts`); a new toast replaces the one on the same `topic`. When the message comes after an `await`, take `toastsForThisPage()` first and use its `show`, so a late answer isn't shown on the page the person went to. After a server action that redirects with its outcome in the address, the page renders `<FlashToast topic="saved" message="Saved." />`. It says it once: not again on a reload, the back button or a page refreshing itself. A button that changes the address itself, with no form, calls `expectAnswer()` (`components/toast/ShowOnce.tsx`) first. Leave the address alone: cleaning it makes the router show the old page after the next save. Never put child content, a link or a name in a toast.

A success closes by itself after 6 seconds or more (longer for more words) and waits while it is hovered or focused; an error (`tone: "error"`) stays until closed. Toasts go when the person leaves the page, so a parent's never shows on a child's screen. They are live regions and never take focus, the close button is 48 px in both skins, kid and editor screens add "Hear it", and nothing moves with reduced motion. Without JavaScript the message shows on the page.

**Form errors (SS-224).** Our own, on every form, in place of the browser's bubbles. `FormErrors` (`components/forms/`) sits in the root layout and listens for fields the browser finds a problem with, so a new form gets it by having `required`, `minLength`, `type` or `pattern` on its fields. On submit each field that needs fixing gets a message beside it (above the choices, for a set of radio buttons), and the page goes to the first one and puts the cursor there. A message goes once its field is right. An error the server sends back (`role="alert"`) is scrolled to as well. To word a field's message, set `data-error` ("Enter your name."); for a field that repeats another, set `data-match` to the first one's `name` and `data-match-error`. These are a help, not a check: the server still validates everything. Without JavaScript the browser's own messages show. The waitlist form is `noValidate` and keeps its own.

**The parent frame (SS-216).** `app/(parent)/layout.tsx` puts `ParentHeader` (`components/parent/`) on every parent page: Bookshelf, Children, Settings, Kid mode and Sign out, with the current section marked. It stays at the top while the page scrolls; on a phone or a tablet held upright only its row of sections does. Settings pages also get the settings menu from `settings/layout.tsx`; the children page and the page that deletes a book start with a `BackLink`.

**One frame for every page (SS-246).** A page inside the app lines up with the menu above it: `mx-auto max-w-6xl px-4 sm:px-8`, the header's own frame. Don't give a page a narrower frame of its own; if long text needs a shorter line, limit the text, not the page. A panel has no outer width (`max-w-*`, `mx-auto`): it fills the column it is put in, and its parent decides that. Side-by-side panels align to their tops (`items-start`), so a short one isn't stretched. Nothing scrolls sideways, down to 360 px.

The page editor is the one wider page. With writing helpers on the page its frame grows to 1600 px (`editorFrameClass`), so the page, the picture panels and the writing helpers fit beside each other; below `xl` they go under the page. A new panel goes into one of `PageEditor`'s slots (`abovePage`, `underPage`, `pictureHelpers`, `wordHelpers`, `afterPage`), never after the editor. The page is drawn to fit its column and its words are scaled with it, never wrapped again, so a line breaks at the same word on a phone, on a wide window and in print. `e2e/editor-layout.spec.ts` checks this.

**The menus on a book (SS-243).** Every book screen, in the parent and the editor group, has `BookNav` (`components/navigation/`): Plan, Pages, Cover and Preview, and for a parent Checks and People, with the current one marked. A new book screen is added there, not linked from one other page. In the editor group a signed-in parent keeps `ParentHeader` above it (`inBook`: it scrolls away, and a phone shows only the sections), in that group's own control sizes; a child never sees it. A signed-in child gets `KidBackBar` (`components/kids/`, SS-217) in its place, in the kid look: "My books" to `/kids/home`, and the child's parts of the book (Plan, Pages, Cover, See it), never a parent page. The menus load nothing, so they show at once with the loading screen, and their links are `SaveFirstLink`, which lets the last save land first. The bookshelf's covers are stand-ins (`BookCover`, the `cover-*` tokens), not the child's art.

**Any page from the editor (SS-245).** The page editor's own menu is `PageJump` (`components/editor/`): back, next, and every page number, with the open one marked. The numbers wrap, and on a phone they scroll in one row. A number is prefetched only when someone points at it. It never shows which pages are finished: no progress nudges on kid screens.

**The logo (SS-222).** An open-book house with a sun in its doorway, and the name in Newsreader. Every header and the marketing footer show it with `BrandLogo` (`components/brand/`), in both skins; don't redraw it or set the name in type beside it. The file is `public/brand/logo.svg`, with outlined lettering, for a white or cream ground. `app/favicon.ico` holds simpler drawings for 16 and 32 px, and `app/apple-icon.png` is the touch icon. Emails carry it as an inline picture ([email.md](email.md)) and the printed book, the PDF and the flipbook show it at the foot of the copyright page (SS-223); after changing the file, run `node scripts/generate-brand-logo.mjs`. The mockups still show the earlier book mark; this wins. No trademark search has been done yet: one is needed before launch.

**Rank actions by weight.** One `primary` per section: the thing the section is for. Other actions in the section are `secondary`; an action repeated on every row of a list is `secondary` too. Going somewhere else, or a minor choice, is a `TextLink` or a `quiet` button. Deleting or withdrawing is `danger`, and its section's heading is `text-danger-dark`. The card itself keeps its `line` border.

**No hex colours** in `app/(parent)`, `app/(account)`, `app/(staff)`, `app/(admin)`, `components/grownUp`, `components/ui`, `components/account`, `components/consent`, `components/parent`, `components/privacy`, `components/staff` or `components/staffView`. A new colour is a token in `globals.css` first.

Staff and admin screens moved onto these in SS-192: sign-in, enrollment and the staff account, the review queue and its item page, and `/admin/view-as`. On the review item page each decision form is its own card with one `primary` button; the on-demand views ("Show the text") and the queue's "Review" links are `secondary`. Forms keep their own `<form>` element inside a `Card`, or carry the card classes themselves, since `Card` is never a form.

`SignOutButton` and `PinInput` keep their own classes because kid screens show them too.

## Checks

- `apps/web/app/skins.test.ts` reads `globals.css`: which groups get the grown-up skin, that `data-skin="grown-up"` is the only scoped skin and shares their rule, the kid defaults, the 40–44 px control height and 3:1 contrast for field borders and the focus outline.
- `apps/web/app/skins.test.ts` also pins the parent rule to its three variables.
- `apps/web/e2e/skins.spec.ts` checks the computed values in a browser on a grown-up screen and a kid screen, and in the kids group: the handoff and the grown-up PIN screen get the grown-up values while the layout and the picker keep the kid ones, and Back stays 48 px.
- `app/(kids)/kids/page.authz.test.tsx` and `app/(kids)/kids/grown-up/page.authz.test.tsx` check which states render inside `data-skin="grown-up"` and that the child's screens never do.
- `apps/web/app/semanticColours.test.ts` checks the contrast of every pairing a `Button` or `Notice` variant draws (4.5:1 for text, 3:1 for icons and edges), and fails if a hex colour appears in the grown-up directories listed above.
- `apps/web/components/ui/ui.test.tsx` checks that the shared components stay real buttons, links and regions with their names, the skin utilities and a focus outline.
