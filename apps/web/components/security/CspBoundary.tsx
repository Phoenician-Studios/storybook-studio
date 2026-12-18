"use client";

import { usePathname } from "next/navigation";
import { useEffect } from "react";
import { needsFullLoad } from "@/lib/security/cspRoutes";

/** The path the current document was loaded from (after redirects), or null if the browser doesn't say. */
export function loadedDocumentPathname(): string | null {
  const entry = performance.getEntriesByType?.("navigation")[0];
  if (!entry?.name) return null;
  try {
    return new URL(entry.name).pathname;
  } catch {
    return null;
  }
}

/**
 * Keeps each page under its own Content Security Policy (SS-119). The CSP is
 * a response header, so a client-side navigation keeps the policy of the
 * page the document was first loaded on. When the page now shown needs the
 * other policy (a sign-in page with Turnstile, or a child screen that must be
 * strict), load it again as a full document. See docs/network-audit.md.
 */
export function CspBoundary() {
  const pathname = usePathname();
  useEffect(() => {
    const loaded = loadedDocumentPathname();
    if (loaded === null || !needsFullLoad(loaded, pathname)) return;
    window.location.replace(window.location.href);
  }, [pathname]);
  return null;
}
