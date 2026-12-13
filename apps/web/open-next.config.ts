import { defineCloudflareConfig } from "@opennextjs/cloudflare";

// Default OpenNext adapter config. Incremental cache (R2 / KV) and queues are
// added when a feature needs ISR or revalidation; until then pages are static
// or rendered on request.
// OpenNext needs a default export for its config file.
export default defineCloudflareConfig({});
