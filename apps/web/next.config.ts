import type { NextConfig } from "next";
import { initOpenNextCloudflareForDev } from "@opennextjs/cloudflare";
import { securityHeaderRules } from "./lib/security/csp";

const nextConfig: NextConfig = {
  // Don't advertise the framework in response headers.
  poweredByHeader: false,
  // Content Security Policy (SS-119): child screens load nothing from another
  // origin; only the sign-in pages allow Turnstile. See docs/network-audit.md.
  async headers() {
    return securityHeaderRules(process.env.NODE_ENV === "development");
  },
};

// Next.js needs a default export for its config file.
export default nextConfig;

// Gives `next dev` access to Cloudflare bindings (D1, R2, ...) through
// getCloudflareContext(). It has no effect on the production build.
void initOpenNextCloudflareForDev();
