# apps/web/CLAUDE.md

The Next.js app (App Router, TypeScript, Tailwind). It runs on **Cloudflare Workers with static assets** (not Pages), built by the OpenNext adapter (`@opennextjs/cloudflare`). The root `CLAUDE.md` rules apply here in full.

## Layout

| Path | What |
|---|---|
| `app/(marketing)/` | Public pages. Home is `/` |
| `app/(account)/` | Parent sign-up (`/sign-up`) and sign-in (`/sign-in`), SS-60. With staff sign-in (`/admin/sign-in`, SS-171), the only pages that load the Turnstile widget. Not indexed |
| `app/(parent)/` | Parent (account owner) area, for example `/family`. Its layout lets in only a signed-in parent with a verified email. Not indexed |
| `app/(editor)/` | Book editor, kid and parent modes, for example `/editor`. Child-facing. Not indexed |
| `app/(kids)/` | Kid sign-in (`/kids`) and the signed-in child's home (`/kids/home`), SS-64. Child-facing; only under a parent session in kid mode. Not indexed |
| `app/(admin)/` | The staff admin surface (SS-110): the review queue (`/admin/review`) and one item (`/admin/review/[kind]/[id]`). Its layout lets in only a staff actor from `currentStaff()` (SS-171) and answers 404 to everyone else. Not indexed. See [docs/staff-review.md](../../docs/staff-review.md) |
| `lib/staff/actions.ts`, `lib/staff/labels.ts` | The review decision server action (records the time-to-resolve metric) and the staff labels (SS-110) |
| `app/(staff)/admin/`, `app/admin/api/` | Staff sign-in (SS-171): `/admin/sign-in`, `/admin/enroll`, `/admin/account`, and the staff auth and enrollment endpoints. Staff only; Turnstile on sign-in. Not indexed. See [docs/staff-auth.md](../../docs/staff-auth.md) |
| `lib/staff/session.ts` | `currentStaff()`: the verified staff member as an `AdminActor` (or null, always null for a parent or child session), `currentStaffSession()` and `getStaffAuth()` |
| `app/layout.tsx` | Root layout shared by every group |
| `wrangler.jsonc` | Worker config: entry `.open-next/worker.js`, assets in `.open-next/assets`. Top level is local only; `env.dev`, `env.staging` and `env.production` hold each environment's bindings ([docs/environments.md](../../docs/environments.md)). Only staging has `workers_dev` on, behind Cloudflare Access (SS-162) |
| `open-next.config.ts` | OpenNext adapter config |
| `lib/bindings.ts` | The only module that reads Cloudflare bindings (D1, the `MEDIA` R2 bucket, the `MEDIA_SIGNING_KEY` secret, the `ANALYTICS` and `SAFETY_METRICS` datasets), for `@storybook-studio/db/access`, `recordProductEvent` and `recordReviewMetric` |
| `lib/auth.ts` | `currentParent()`: the verified parent for this request as a policy actor (or null, also in kid mode), `currentChild()` and `currentKidMode()` for kid mode (SS-64), and `getParentAuth()` for the auth route. See [docs/auth.md](../../docs/auth.md) |
| `lib/email.ts` | Account email transport per environment: a local outbox (`.dev-outbox/`, gitignored) for development; Plunk (`packages/email`) in deployed environments once `PLUNK_SECRET_KEY` and `EMAIL_FROM` are set ([docs/email.md](../../docs/email.md)) |
| `app/api/auth/[...all]/route.ts` | Better Auth's parent endpoints (sign-up, sign-in, sign-out, session, email verification). Fails closed with a 503 when a setting is missing |
| `components/account/` | Sign-up and sign-in forms, the Turnstile widget and the set-up stepper |
| `app/(parent)/consent/`, `app/(parent)/settings/consent/` | The direct notice and verifiable parental consent (SS-61), and the consent record with withdrawal. See [docs/consent.md](../../docs/consent.md) |
| `lib/consent/` | The direct notice (versioned, draft copy), the VPC verifier per environment (none deployed until SS-54) and the consent server actions |
| `components/consent/` | The notice, the verification fields and the separate-consent toggles (SS-62) |
| `app/(parent)/family/children/`, `lib/children/`, `components/children/` | Child profiles (SS-63): the list and add form, the server action, labels and the preset avatars. See [docs/child-profiles.md](../../docs/child-profiles.md) |
| `lib/kids/`, `components/kids/` | Kid mode (SS-64): the server actions (start kid mode, child sign-in, all done), the picture password (one picture per PIN digit) and the picture pad. See [docs/child-profiles.md](../../docs/child-profiles.md) |
| `app/(parent)/settings/grown-up-pin/`, `app/(kids)/kids/grown-up/`, `lib/grownUp/`, `components/grownUp/` | The grown-up PIN (SS-65): set or change it with the password, leave kid mode with it, the server actions, the allowed return paths, and `GrownUpPinGate`, the approval gate later tickets reuse (print, sharing). See [docs/auth.md](../../docs/auth.md#grown-up-pin-ss-65) |
| `app/(parent)/settings/privacy/`, `lib/privacy/` | The parent privacy dashboard (SS-66): each child’s data, the download (`export/route.ts`, JSON; `export/archive/` the ZIP with drawings and recordings and its signed download URL, SS-166), deleting a child behind the grown-up PIN, deleting the whole account behind the PIN and the password (SS-165; `/account-deleted` is where the parent lands, signed out), the separate-consent toggles, and the date of a deletion scheduled by a withdrawal. See [docs/privacy-dashboard.md](../../docs/privacy-dashboard.md) |
| `e2e/`, `playwright.config.ts` | E2E tests (Playwright, `npm run test:e2e`) against `next dev` on a local D1 |
| `lib/ai/server.ts` | `aiClientFor(actor)` (SS-82): the one way an AI endpoint gets the AI client, with the D1 level, quota and AI-use log bound to the verified actor. See [docs/ai-gateway.md](../../docs/ai-gateway.md) |
| `components/ai/`, `lib/aiVersions/` | AI labels and versions (SS-86): `AiHelperLabel` (every AI output, never the child's own work), `AiVersionPicker` ("Keep my drawing" selected on open), `AiPictureOverlay` (the AI picture in the editor with the one-tap undo, via `PageEditor`'s `aiPicture`); the server actions (choose, undo) and the server-side view with signed URLs and labels. Client components get labels as props and never import `packages/ai` |
| `components/preview/` | `PagePreview`: one page as the preview shows it, with the AI label and the page credit (SS-86; the full preview is SS-94); `PersonalInfoNotices`, the personal-info notices in the print checks with "Keep it" (SS-173); `Flipbook` (SS-94), the read-only flipbook of the printed pages in print order (`planInterior`, as the print renderer) with a CSS 3D page turn (none under reduced motion), keyboard and button navigation, and trim, bleed and safe-area guides in `preflight` mode only; `FlipbookPage` places one printed page with packages/book-layout geometry and the print renderer's rules (picture fill, AI label, keepsake type); reused by the web flipbook viewer (SS-102). `RefreshingFlipbook` asks the server for fresh signed picture URLs (`router.refresh()`) before they expire and when a picture fails to load |
| `app/(editor)/books/[bookId]/flipbook/`, `lib/preview/flipbookView.ts` | The flipbook preview page (SS-94) for the kid-mode child or the parent: pages, AI state and signed picture URLs read as the session actor. `?trim=` picks the format (hardcover until one is chosen), `?preflight=1` shows the guides |
| `app/(parent)/books/[bookId]/preview/`, `lib/preview/` | The parent's print checks (SS-173): the layout checks (SS-95, `getBookPreflight`, shown by `components/preview/PreflightChecks.tsx`; `?trim=` picks the format) and the private-print release check behind the grown-up PIN, and the "Keep it" server action (`keepForPrivatePrintAction`). See [docs/story-text-filters.md](../../docs/story-text-filters.md#keeping-personal-information-in-a-private-print-ss-173) |
| `lib/log.ts` | `serverLog`: scrubbed structured logs for server code (SS-35). See [docs/observability.md](../../docs/observability.md) |
| `app/media/[token]/route.ts` | Signed, short-lived media URLs (SS-32): serves and accepts R2 objects for a valid token only. See [docs/media-storage.md](../../docs/media-storage.md) |
| `components/editor/` | Page editor (SS-71): `PageEditor` (layout picker and page), `PageTextBox` (TipTap text inside the layout's text box), `WordHelper` (spelling hint), `PersonalInfoPrompt` (the gentle story-text filter prompt, SS-106; `PageEditor` shows it when its `onSaveText` reports personal information), `DrawingCanvas`, `ToolRail`, `PlacePanel` and `LayersPanel` (drawing). `BookPageEditor` and `/books/[bookId]/pages/[number]` (SS-70) open a saved page: its words, layout and picture (a signed URL, kept under new drawing when saved again), the outline's note, and links to the pages around it; saves go through `lib/editor/pageActions.ts` (text, layout) and the drawing actions. `/editor` stays a preview that saves nothing |
| `lib/drawing/` | Drawing model and renderer (SS-73): layers of strokes, fills, shapes and stickers in page inches, pure edits, undo history, brush textures, and the 300 DPI print export. One renderer draws both the screen and the export, one canvas or buffer per layer. `PageEditor`'s `onSaveDrawing` saves the export as the page's drawing a short while after it changes (`useDrawingAutosave`; `lib/editor/saveDrawing.ts` and the server actions in `lib/editor/drawingActions.ts`: a signed upload URL, then `setPageDrawing`) |
| `app/(parent)/books/[bookId]/people/`, `lib/books/` | Shared books (SS-87): the parent picks each family member's roles on a book (writer, illustrator, editor; none = read only) and the book's mode, through `setContributorRolesAction` and `setBookModeAction`. The family page lists the family's books and links here |
| `components/planner/`, `lib/planner/`, `app/(editor)/books/[bookId]/plan/` | Story planner (SS-67, SS-68): the Junior five-card spine (`StoryPlan`) and the Explorer board (`ExplorerPlanner`, `ExplorerPlan`: character sheet, setting, story type, beginning/middle/end cards moved by dragging (dnd-kit) or with move buttons), both matching the `story_plan` table. A new plan opens Junior for children 5 to 8 and Explorer for 9 to 12 and grown-ups; `SavedPlanner` autosaves a book's plan through `saveStoryPlanAction`, one save at a time. "Start a story" on the kid home creates the book (`startStoryAction`). Under a finished plan, `MakePages` picks the length and makes the pages (`makeOutlinePagesAction`, SS-70), then shows the outline from `planToOutline` (`lib/planner/outline.ts`): notes per page, never page text. `/planner` is a preview that saves nothing |
| `app/(editor)/books/[bookId]/cover/`, `components/cover/`, `lib/cover/` | The cover designer (SS-91): front, spine and back from `coverGeometry` (`printSpecs`, `planInterior`, `spineTextFits`: the same as the print renderer) in a theme, with the blurb and then the dedication on the back cover (`backCoverText`, as in print). Words save through `saveCoverTextAction` (`updateCoverText`, scanned by the story-text filter) and show `PersonalInfoPrompt` when it finds personal information. The theme and book size are preview only, not stored yet; no cover drawing or author photo yet |
| `lib/editor/` | Editor logic: gentle spellcheck (Hunspell in a web worker, decorations only), the fit-to-box guard that keeps text inside the safe area, `plainText` (the page's words for saving) and `readAloud` (the app's own prompts, on-device voices only) |
| `scripts/smoke-staging.mjs` | Staging smoke check (SS-162): without an Access login every path must redirect to the Cloudflare Access login. `npm run smoke:staging`; CI runs it after each staging deploy |
| `scripts/copy-dictionary.mjs` | Copies the en-US dictionary into `public/dictionaries/` (gitignored) before `dev` and `build` |
| `authz-exempt.json` | Routes with no authorization test because they never touch family data, each with a reason |
| `vitest.config.ts` | Runs the colocated tests: `*.authz.test.ts` route tests and component tests (`// @vitest-environment jsdom`) |

Route groups (folders in parentheses) don't add a URL segment, so two groups can't both define the same path.

## Rules for this app

- **Adapter-supported features only.** Check the OpenNext Cloudflare docs before using a Next.js feature that needs a Node server (for example `next/image` optimisation with a custom loader, ISR, `after()`, middleware with Node APIs). If unsure, run `npm run build:worker` and `npm run preview` before pushing. CI runs the adapter build on every PR.
- **Don't use the Edge runtime** (`export const runtime = "edge"`). OpenNext runs everything on the Node.js-compatible Workers runtime.
- **No third-party scripts, fonts, pixels or SDKs** in the root layout or any child-facing group. That includes `next/font/google` and hosted analytics. Use the system font stack or self-hosted fonts in `public/`. Product analytics are server side only (`recordProductEvent`, Analytics Engine).
- **Nothing changes the child's words on its own.** The editor turns off browser spellcheck, autocorrect, autocapitalize and Grammarly (some browsers spellcheck in the cloud). Spellcheck runs on the device and only underlines; a word changes only when the child taps a suggestion.
- **Log through `serverLog`** (`lib/log.ts`), never `console` directly with request data: it scrubs every line. Invocation logs are off for this Worker because media URLs carry tokens in the path; keep them off.
- **Build the actor from `currentParent()`** (or `currentChild()` on kid screens, `currentStaff()` on staff screens), never from a family or user ID in the request. `currentParent()` returns null until the parent has verified their email, and while the device is in kid mode.
- **No cookies or child data before consent.** Pages in `(parent)` and `(editor)` must check consent and the policy layer on the server once those land; the UI check alone is never enough.
- **Every route has an authorization test.** Each `page`, `layout`, `template`, `default`, `not-found` and `route` file under `app/`, `middleware`/`proxy`, and every `"use server"` module needs a colocated `<name>.authz.test.ts` that imports it and covers allowed, denied and cross-family cases (for example `app/api/books/route.authz.test.ts`). A route that never touches family data can instead be listed in `authz-exempt.json` with a reason; the check fails once an exempt route reaches `@storybook-studio/db`, even through the app's own modules. CI runs this check (`npm run check:authz-coverage`) as part of the required `Authorization tests` job.
- **No D1, R2 or Drizzle in app code.** Pages, route handlers and server actions call `@storybook-studio/db/access`, which checks the policy layer. ESLint (`dataAccessBoundary` from `@storybook-studio/policy/eslint`) enforces this.
- **Bindings** (D1, R2, Durable Objects, Queues) go in `wrangler.jsonc` in the top level and in every environment (`dev`, `staging`, `production`): Wrangler doesn't inherit bindings, and each environment needs its own resource. Read them with `getCloudflareContext()` from `@opennextjs/cloudflare` only in `lib/bindings.ts` (`getBindings()`), which hands them to the data-access modules; never in a page or route handler directly. ESLint allows `getCloudflareContext` in that one file. Run `npm run cf-typegen` after changing bindings.
- **No `account_id` or resource IDs invented here.** They come from the real Cloudflare account.
- Next.js, PostCSS, ESLint and OpenNext config files and `page.tsx` / `layout.tsx` / `not-found.tsx` need default exports; everything else uses named exports.

## Commands (run from the repo root)

| Task | Command |
|---|---|
| Dev server (Next.js, Node) | `npm run dev` |
| Lint / typecheck | `npm run lint` / `npm run typecheck` |
| Authorization tests and coverage check | `npm run test:authz` |
| E2E tests (needs `.dev.vars`) | `npm run test:e2e` |
| Workers build (OpenNext) | `npm run build:worker` |
| Check the Worker bundle without deploying | `npm run check:worker` (after `build:worker`; every environment) |
| Remote migrations and deploys | CI only, see [docs/environments.md](../../docs/environments.md) |
| Run the built Worker locally (workerd) | `npm run preview` |
| Check staging is behind Cloudflare Access | `npm run smoke:staging` (needs internet access to the staging URL) |
