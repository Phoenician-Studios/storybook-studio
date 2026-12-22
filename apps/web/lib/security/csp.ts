// Content Security Policy for the web app (SS-119). Child screens may load
// nothing from another origin: no third-party scripts, fonts, pixels, frames
// or SDKs (CLAUDE.md, Legal Workplan §1). The policy is sent as a response
// header from next.config.ts `headers()`, which `next dev`, the OpenNext
// build and `npm run preview` all apply.
//
// Inline scripts: Next.js App Router streams its RSC payload in inline
// <script> tags. Nonces would need a proxy (middleware) on every request and
// would make every page dynamic, so script-src allows 'unsafe-inline' and
// otherwise only 'self'. That still blocks every script from another origin,
// which is what this policy is for. See docs/network-audit.md.

import { turnstilePaths } from "./cspRoutes";

/** Escapes a literal for use inside a path-to-regexp / RegExp pattern. */
function escapeForPattern(literal: string): string {
  return literal.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&");
}

/** Cloudflare Turnstile's origin: bot protection on the account and staff sign-in pages only. */
export const turnstileOrigin = "https://challenges.cloudflare.com";

/**
 * Third-party origins approved as integral vendors on child routes. Empty:
 * every request a child screen makes goes to the app's own origin. Adding one
 * needs a terms check and a Legal Workplan entry first (docs/network-audit.md),
 * and the E2E network audit reads this same list.
 */
export const childRouteApprovedOrigins: readonly string[] = [];

export { turnstilePaths } from "./cspRoutes";

export interface CspOptions {
  /** Allow Cloudflare Turnstile (account and staff sign-in pages only). */
  readonly turnstile: boolean;
  /** `next dev`: React's dev build needs eval for its debugging features. */
  readonly development: boolean;
}

/** The policy as a header value. */
export function contentSecurityPolicy({ turnstile, development }: CspOptions): string {
  const extra = turnstile ? [turnstileOrigin] : [...childRouteApprovedOrigins];
  const directives: Record<string, readonly string[]> = {
    "default-src": ["'self'"],
    "script-src": ["'self'", "'unsafe-inline'", ...(development ? ["'unsafe-eval'"] : []), ...extra],
    "style-src": ["'self'", "'unsafe-inline'"],
    // Signed media URLs (/media/[token]) are our own origin; blob: holds the
    // character library's cut-outs and photos before upload, data: small icons.
    "img-src": ["'self'", "data:", "blob:"],
    "font-src": ["'self'", "data:"],
    "media-src": ["'self'", "blob:"],
    // 'self' covers the book room's same-origin WebSocket (and `next dev`'s hot reload).
    "connect-src": ["'self'", ...extra],
    "worker-src": ["'self'"],
    "frame-src": turnstile ? [turnstileOrigin] : extra.length > 0 ? extra : ["'none'"],
    "object-src": ["'none'"],
    "base-uri": ["'self'"],
    "form-action": ["'self'"],
    "frame-ancestors": ["'none'"],
    "manifest-src": ["'self'"],
  };
  return Object.entries(directives)
    .map(([name, values]) => `${name} ${values.join(" ")}`)
    .join("; ");
}

export interface HeaderRule {
  readonly source: string;
  readonly headers: { key: string; value: string }[];
}

/**
 * Routes that send their own, stricter `default-src 'none'; sandbox` policy
 * (signed, short-lived file URLs: media, the book PDF and the data-export
 * archive). They are left out of the rules below so the route's own header is
 * the only one, whatever the adapter does when two set the same key. As
 * path-to-regexp patterns relative to "/".
 */
export const ownPolicyRoutePatterns: readonly string[] = [
  "media\\/",
  "books\\/[^/]+\\/pdf\\/[^/]+$",
  "settings\\/privacy\\/export\\/archive\\/[^/]+$",
];

/**
 * next.config.ts `headers()`. Every path gets the strict policy, except the
 * Turnstile pages, which get the same policy plus Turnstile's origin, and the
 * routes in `ownPolicyRoutePatterns`. Next.js applies the last matching rule
 * for a header key, so the Turnstile rules come after the general one; the
 * paths are also excluded from the general rule so the order can't matter.
 */
export function securityHeaderRules(development: boolean): HeaderRule[] {
  const turnstilePattern = turnstilePaths.map((path) => escapeForPattern(path.slice(1))).join("|");
  const excluded = [...ownPolicyRoutePatterns, `(?:${turnstilePattern})$`].join("|");
  const general: HeaderRule = {
    source: `/((?!${excluded}).*)`,
    headers: [
      { key: "Content-Security-Policy", value: contentSecurityPolicy({ turnstile: false, development }) },
    ],
  };
  const turnstilePages: HeaderRule[] = turnstilePaths.map((path) => ({
    source: path,
    headers: [{ key: "Content-Security-Policy", value: contentSecurityPolicy({ turnstile: true, development }) }],
  }));
  return [general, ...turnstilePages, ...sharedPageRules];
}

/**
 * The page a family share link opens (SS-103): never indexed, and never named
 * to another site, because its address is the key. It keeps the strict child
 * policy from the general rule above.
 */
const sharedPageRules: readonly HeaderRule[] = [
  {
    source: "/share/:path*",
    headers: [
      { key: "X-Robots-Tag", value: "noindex, nofollow, noarchive, nosnippet, noimageindex" },
      { key: "Referrer-Policy", value: "no-referrer" },
    ],
  },
];
