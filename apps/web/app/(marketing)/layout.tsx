import type { ReactNode } from "react";
// Design B's serif (SS-45), self-hosted from npm: served from our own origin,
// no font service. Newsreader, SIL OFL 1.1 (public/licenses/newsreader-OFL.txt).
import "@fontsource-variable/newsreader/wght.css";

// Route group for the public marketing pages: the grown-up skin plus the
// marketing tokens in globals.css (docs/skins.md). No third-party scripts,
// fonts, pixels or embeds; only the landing page loads Turnstile, for its
// waitlist form (lib/security/cspRoutes.ts).
export default function MarketingLayout({ children }: { children: ReactNode }) {
  return <div data-route-group="marketing">{children}</div>;
}
