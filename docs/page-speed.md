# Page speed (SS-236)

A tap on a link shows the next screen at once, and the page follows quickly. This was broken until 2026-12-26: every navigation showed nothing for up to a second. This page says why, and what keeps it from coming back.

## What was slow

1. **Nothing showed until the whole page was ready.** Every signed-in page depends on the session, so it is rendered per request. Without a `loading.tsx`, Next.js keeps the old screen until the server has finished, and has no loading screen to prefetch.
2. **The Worker ran far from its database.** A D1 query takes under a millisecond, but the web Worker ran near the visitor and D1 runs in eastern North America, so each query paid the distance.
3. **Queries waited in a row for no reason.** Layouts and pages each verified the session again, and the resource loaders and the page editor asked one question at a time.

Measured on a local Workers build with 25 ms added to each D1 call, standing in for the distance:

| | Before | After |
|---|---|---|
| Tap to first response, parent pages | 240 to 360 ms | about 20 ms |
| Tap to first response, bookshelf to planner | about 700 ms | about 20 ms |
| A book page in the editor, server time | about 2.0 s | about 0.5 s |

The Worker's place isn't in these numbers: it makes each of those 25 ms steps shorter in the deployed app.

## The rules

- **Every page has a `loading.tsx` beside it**, one line that re-exports a screen from `components/loading/PageLoading.tsx`. Beside it, not only higher up: a `loading.tsx` in a parent folder doesn't show when moving between two pages below it. A page that must not have one is listed with a reason in `app/pageSpeed.test.ts`.
- **A loading screen loads nothing** and says nothing about the family. It is sent before the page has checked who is asking.
- **A page with a loading screen can't answer 404 or redirect with an HTTP status**, because the response has already started. `notFound()` still shows "Page not found" and `redirect()` still redirects, in the browser. Checks that need a real status belong in the layout (as in the parent and admin layouts) or on a page without a loading screen (as for share links).
- **The Worker runs beside D1**: `placement.region` in `apps/web/wrangler.jsonc`, for every environment. A database created somewhere else needs its own region.
- **Ask who is acting through `lib/auth.ts`** (`currentParent`, `currentChild`, `currentKidMode`). They share one session check per page render. Server actions and route handlers check again every time.
- **Queries that don't need each other's answer run together** with `Promise.all`. Keep the order where a check decides whether the next question may be asked, for example an AI level whose refusal is audited.

## What checks them

| Check | Fails when |
|---|---|
| `apps/web/app/pageSpeed.test.ts` | A page has no loading screen and no reason, or an environment isn't placed beside D1 |
| `apps/web/lib/auth.test.ts` | One render verifies the session more than once |
| `packages/db/test/access/loaderRoundTrips.test.ts` | Loading a book or a page takes more round trips in a row than it needs |

All three run with `npm test`, on every PR.

In E2E tests, call `pageReady(page)` (`e2e/helpers.ts`) before looking once at what is on a page: right after a navigation it may still be the loading screen. Assertions that wait (`toBeVisible`) don't need it.

## Seeing it for yourself

`npm run dev` doesn't prefetch and compiles pages on first use, so it always feels slower. Use `npm run preview`. For the deployed app, look at the Worker's wall time in the Cloudflare dashboard: CPU time far below wall time means it is waiting on round trips.
