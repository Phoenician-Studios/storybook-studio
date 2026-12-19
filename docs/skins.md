# The two skins: kid and grown-up (SS-185)

The app has one set of design tokens (`apps/web/app/globals.css`) and two looks. The look is chosen by the `data-route-group` attribute each route group's layout already sets, so the screen changes when the device passes between a grown-up and a child.

> **The UI mockups still show the old style on grown-up screens.** Until they are updated, this page wins for parent, account, marketing and staff screens: don't build the rounded, bold, coloured-outline style from the mockups there. Kid and editor screens still follow the mockups.

## Which route group gets which skin

| Route group (`data-route-group`) | Skin |
|---|---|
| `kids` (`app/(kids)`), `editor` (`app/(editor)`) | Kid |
| `parent` (`app/(parent)`), `account` (`app/(account)`), `marketing` (`app/(marketing)`) | Grown-up |
| `staff` (`app/(staff)`), `admin` (`app/(admin)`) | Grown-up |
| Anything outside a group (the root 404) | Kid values, the default |

Parent-facing screens that live inside the kids group (the device handoff, "Grown-ups only") keep the kid skin for now; SS-187 covers them.

## What each skin looks like

| | Kid | Grown-up |
|---|---|---|
| Ground | Paper-kid `#FFF4E2` | White; cream (`paper`) only as a small accent |
| Corners | 16 px cards and buttons, 12 px fields | 8 px everywhere |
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
- **Grown-up screens:** `rounded-card` / `rounded-control` / `rounded-field`, `border-card border-line` on cards, `font-strong` for labels, buttons and links, `min-h-control` on controls, `focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-focus`. Primary buttons are teal with white text; secondary ones are white with a 1 px ink border. No `rounded-2xl`, `border-2`, `font-bold` or `min-h-12`, and no marigold or coral for decoration.
- **Kid and editor screens don't change with this.** They keep their own classes (`rounded-2xl`, `min-h-14`, `font-bold` and so on). The staff-view banner looks the same in every group.
- **A new route group** must be added to the grown-up rule in `globals.css` (and to `app/skins.test.ts`) if it is for grown-ups. A child-facing group needs nothing: it gets the kid values.
- The marketing site's own direction is SS-188 and SS-45.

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

Warning has its own amber so that marigold stays the mark of the child's own work.

## Shared components (SS-186)

`apps/web/components/ui/`. Each one reads the skin variables, so it takes the look of the route group it is shown in. Grown-up screens use these instead of repeating the classes.

| Component | What it is |
|---|---|
| `Card` | A white panel: `rounded-card border-card border-line`. `as` (`section`, `div`, `li`), `padding` (`sm`, `md`, `lg`), `gap`. A `section` needs `aria-labelledby` |
| `Button` | A real `<button>`; `type` is required. `variant`: `primary` (filled teal), `secondary` (white, 1 px ink border), `quiet` (teal text, no border), `danger` (filled danger) |
| `ButtonLink` | A real `<a>` that looks like a button, for a download |
| `TextLink` | A text link (`next/link`); `textLinkClass` for a plain `<a>` |
| `Notice` | A short message in a box. `tone`: `neutral`, `info`, `warning`, `danger`; pass the `role` (`status` or `alert`) it had |

**Rank actions by weight.** One `primary` per section: the thing the section is for. Other actions in the section are `secondary`; an action repeated on every row of a list is `secondary` too. Going somewhere else, or a minor choice, is a `TextLink` or a `quiet` button. Deleting or withdrawing is `danger`, and its section's heading is `text-danger-dark`. The card itself keeps its `line` border.

**No hex colours** in `app/(parent)`, `app/(account)`, `components/grownUp`, `components/ui`, `components/account`, `components/consent` or `components/privacy`. A new colour is a token in `globals.css` first.

Not migrated yet: staff and admin screens, the marketing page (SS-45, SS-188), and the grown-up screens inside the kids group (SS-187). `SignOutButton` and `PinInput` keep their own classes because kid screens show them too.

## Checks

- `apps/web/app/skins.test.ts` reads `globals.css`: which groups get the grown-up skin, the kid defaults, the 40–44 px control height and 3:1 contrast for field borders and the focus outline.
- `apps/web/e2e/skins.spec.ts` checks the computed values in a browser on a grown-up screen and a kid screen.
- `apps/web/app/semanticColours.test.ts` checks the contrast of every pairing a `Button` or `Notice` variant draws (4.5:1 for text, 3:1 for icons and edges), and fails if a hex colour appears in the grown-up directories listed above.
- `apps/web/components/ui/ui.test.tsx` checks that the shared components stay real buttons, links and regions with their names, the skin utilities and a focus outline.
