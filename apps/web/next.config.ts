import type { NextConfig } from "next";
import { initOpenNextCloudflareForDev } from "@opennextjs/cloudflare";

const nextConfig: NextConfig = {
  // Don't advertise the framework in response headers.
  poweredByHeader: false,
};

// Next.js needs a default export for its config file.
export default nextConfig;

// Gives `next dev` access to Cloudflare bindings (D1, R2, ...) through
// getCloudflareContext(). It has no effect on the production build.
void initOpenNextCloudflareForDev();
