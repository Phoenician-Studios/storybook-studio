# Network audit of child screens (SS-119)

No third-party analytics, pixels, attribution, ad SDKs or any other third-party request on a child-facing screen (Legal Workplan §1 Blockers and §3 Phase 1 "Network audit", a P0 launch item; product plan §6 and §7, "Analytics and ops"; CLAUDE.md "Tracking"). This page records how that is enforced and the audit itself.

## What counts as a child screen

Everything a child reaches in kid mode: the `(kids)` route group (`/kids`, `/kids/home`, `/kids/grown-up`) and the `(editor)` route group (the story planner `/books/[bookId]/plan`, the page editor `/books/[bookId]/pages/[number]` with its drawing tools, word helper, version history, "My characters" and "Photo of paper" panels, the cover designer `/books/[bookId]/cover`, the flipbook `/books/[bookId]/flipbook`, the web flipbook viewer `/books/[bookId]/read` (SS-102, [flipbook-viewer.md](flipbook-viewer.md)), and the `/editor` and `/planner` previews), plus the root layout they render in. The parent area is closed in kid mode.

**Approved integral vendors on child routes: none.** Every request a child screen makes goes to the app's own origin, including pictures and uploads (signed, short-lived `/media/[token]` URLs), fonts (self-hosted with `@fontsource`), the spellcheck dictionary (`/dictionaries/`) and its web worker, and the book room's WebSocket. AI, moderation, speech and email vendors are called by the server only, never by the browser. Voice typing (SS-72) records with plain Web Audio and posts the clip to our own `/api/pages/<pageId>/voice`; the server reaches Azure AI Speech through AI Gateway, so no speech host is in any CSP (it is a separate-consent vendor, `voice_input`, not a child-route origin; [voice-typing.md](voice-typing.md)). The browser's own `SpeechRecognition`, which streams audio to the browser vendor, is never used (a guard test in `packages/ai`). The word helper and read-back (SS-78) are the same: the panel calls our own server actions, and "Hear my page" posts to our own `/api/pages/<pageId>/read-back` and plays the answer from a `blob:` URL (`media-src 'self' blob:`); the server reaches Anthropic and Azure AI Speech through AI Gateway, under the `ai_features` consent ([word-helper-read-back.md](word-helper-read-back.md)). The web flipbook viewer (SS-102) uses that same endpoint for "Hear page N" and adds no request of its own: its pictures are signed `/media/[token]` URLs and it has no analytics, social or sharing code. The list lives in `childRouteApprovedOrigins` (`apps/web/lib/security/csp.ts`); adding an origin needs the terms check in Legal Workplan §2.4/§2.8 and a separate consent toggle where the disclosure isn't integral, and the CSP and the E2E audit both read that list.

Cloudflare Turnstile (`challenges.cloudflare.com`) is bot protection on the parent sign-up and sign-in pages, staff sign-in and the landing page's waitlist form (switched off since SS-213, the policy kept for when it reopens) only (`/sign-up`, `/sign-in`, `/admin/sign-in` and `/`, SS-45). It is never on a child screen. The landing page is a public marketing page for grown-ups: no child screen links to it, and moving between it and any other page is a full page load (`CspBoundary`), so a child screen never runs under its policy. The other marketing pages (the privacy notice, `/waitlist/confirm`, `/waitlist/leave`) stay strict. The landing page loads nothing else from another origin: its serif is self-hosted (`@fontsource-variable/newsreader`) and its pictures are files in `public/marketing/`; `e2e/waitlist.spec.ts` fails on any other origin there, and on any at all on the confirm and leave pages.

**The shared copy of a book** (`/share/[token]`, the `(shared)` route group, SS-103, [share-links.md](share-links.md)) isn't reached in kid mode, but children read it too, so it follows the same rules: the strict policy, the static check and the same audit in `apps/web/e2e/share-links.spec.ts`, run as someone with no account. It also sends `X-Robots-Tag: noindex` and `Referrer-Policy: no-referrer` (`sharedPageRules` in `csp.ts`).

## The three checks

| Check | Where | When it runs | Fails when |
|---|---|---|---|
| Content Security Policy | `apps/web/lib/security/csp.ts`, sent by `next.config.ts` `headers()` | Every response, in `next dev`, the OpenNext build and `npm run preview` | The browser blocks any script, frame, font, image, fetch or WebSocket to another origin on child screens |
| Static check | `apps/web/scripts/check-child-third-party.mjs` (tests next to it) | `npm run lint` (CI "Lint" step) | A file reachable by import from the child route groups or the root layout imports `next/script`, `next/font/google`, `@next/third-parties` or a known analytics/tracking/ads/error-reporting SDK, names an `http(s)://` URL on another host, or renders an `<iframe>` |
| E2E network audit | `apps/web/e2e/child-network-audit.spec.ts`, and `share-links.spec.ts` for the shared copy | `npm run test:e2e` (CI "E2E tests" job) | In kid mode, any request goes to another origin, a child page lacks the strict CSP, the app trips a CSP violation on any screen, or an injected third-party script isn't blocked; or moving to or from a sign-in page by client-side navigation keeps the wrong policy |

### The policy

Child routes (and every other path, except below) get:

```
default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline';
img-src 'self' data: blob:; font-src 'self' data:; media-src 'self' blob:; connect-src 'self';
worker-src 'self'; frame-src 'none'; object-src 'none'; base-uri 'self'; form-action 'self';
frame-ancestors 'none'; manifest-src 'self'
```

- The four Turnstile pages (`turnstilePaths`) get the same policy plus `https://challenges.cloudflare.com` in `script-src`, `connect-src` and `frame-src`.
- `next dev` adds `'unsafe-eval'` to `script-src` (React's development build needs it). The production build and `npm run preview` don't.
- The signed file routes (`/media/[token]`, the book PDF `/books/[bookId]/pdf/[token]` and the data-export archive `/settings/privacy/export/archive/[token]`) keep their own `default-src 'none'; sandbox` and get no second policy.
- **Client-side navigation:** a browser keeps the CSP of the document it first loaded for every client-side navigation after it (a Next.js `Link`, `router.replace`, a server action's `redirect()`). `CspBoundary` (`apps/web/components/security/CspBoundary.tsx`, in the root layout) compares the policy the current path needs (`cspKindFor`, `apps/web/lib/security/cspRoutes.ts`) with the policy of the path the document was loaded on, and loads the page again as a full document when they differ. So "Grown-up sign-in" on `/kids`, or signing out, gets a sign-in page where Turnstile works, and leaving a sign-in page gets the strict policy back. The E2E spec tests both directions.
- **Inline scripts:** Next.js App Router streams its page data in inline `<script>` tags, so `script-src` allows `'unsafe-inline'` but no other origin. Nonces would need a proxy (middleware) on every request and would make every page dynamic; that is an open hardening decision (XSS defence in depth), not needed to block third-party scripts.

## Audit record

| | |
|---|---|
| Date | 2026-12-18; the web flipbook viewer added 2026-12-19 |
| Build | `next dev` on a local D1 (the E2E set-up), Chromium (Playwright 1.63); headers also checked on the OpenNext build under `npm run preview` (workerd) |
| Data | Synthetic only: a generated parent email, child nickname "Pip", AI level Off |
| Screens covered (kid mode) | `/kids` (picker and picture password), `/kids/home`, "Start a story" and the Junior planner with "Make my pages" (`/books/[bookId]/plan`), the page editor (`/books/[bookId]/pages/1` with typing and spellcheck, a crayon stroke saved through a signed upload URL; `?history=1`; `/pages/2`), the cover designer, the flipbook (normal and `?preflight=1`), the web flipbook viewer `/books/[bookId]/read` (before approval; after a parent approves the book, at desktop width with the pages turned by button and keyboard, and at phone width, one page at a time), `/editor`, `/planner`, `/kids/grown-up` |
| Requests seen | 300+, all to the app's own origin: page and RSC/server-action requests, `/_next/static/` chunks, CSS and self-hosted fonts, `/api/auth/get-session`, `/dictionaries/en-US.aff` and `.dic`, `/media/[token]` (drawing upload and signed pictures) |
| Third-party hosts seen | None |
| CSP | The strict policy on every page loaded in kid mode; no CSP violation from the app; an injected `<script src>` on another origin was blocked before it left the browser (`script-src-elem`) |
| Result | **Pass** |

Not covered by a live run: "Photo of paper" upload and processing (SS-74) are off locally (no `IMAGES` binding or `paper-drawing-upload` flag), and Story Coach, the word helper, read-back (SS-78), the viewer's read-aloud (SS-102, the same endpoint) and Magic Polish need an AI level above Off and a local AI Gateway. Their browser code is in the static check's import graph, their uploads go to signed `/media/[token]` URLs and their vendor calls are server side; the CSP applies to them the same way. Re-run the audit (the E2E spec) with them on when those features are enabled in an environment.

## When to re-run

The E2E audit and the static check run on every PR. Re-record this page's audit table when a new child screen ships, when an integral vendor is approved for child routes, or before launch on staging.
