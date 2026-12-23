// Which Content Security Policy a path gets (SS-119), without the policies
// themselves, so client code can import it: the root layout's CspBoundary
// reads it, and child screens must not name Turnstile's origin
// (scripts/check-child-third-party.mjs). The policies are in ./csp.ts.

/**
 * The pages that show the Turnstile widget (components/account/Turnstile.tsx).
 * Paths, not route groups. "/" is the public landing page, whose waitlist
 * form has the widget when it is open (SS-45; switched off by SS-213, which
 * a setting can undo, so the policy stays); it is a grown-up marketing page, never a child
 * screen, and a child's screens never link to it. The rest of the marketing
 * group (the privacy notice, the waitlist's confirm and leave pages) stays
 * strict.
 */
export const turnstilePaths: readonly string[] = ["/", "/sign-up", "/sign-in", "/admin/sign-in"];

/** "turnstile": the strict policy plus Turnstile's origin. "strict": every other page. */
export type CspKind = "turnstile" | "strict";

export function cspKindFor(pathname: string): CspKind {
  return turnstilePaths.includes(pathname) ? "turnstile" : "strict";
}

/**
 * A browser keeps the CSP of the document it first loaded for every
 * client-side navigation after it (Next.js `Link`, `router.push`, a server
 * action's `redirect()`). True when the page now shown needs a different
 * policy from the one the document was loaded with, so only a full load gets
 * the right header: Turnstile can't load under the strict policy, and a child
 * screen must not run under the Turnstile one.
 */
export function needsFullLoad(loadedPathname: string, currentPathname: string): boolean {
  return cspKindFor(loadedPathname) !== cspKindFor(currentPathname);
}
