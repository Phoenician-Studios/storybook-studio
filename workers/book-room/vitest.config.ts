import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// Vitest needs a default export.
// The room's logic (src/core) runs in Node against node:sqlite. The Durable
// Object class imports the runtime module `cloudflare:workers`, which only
// exists in workerd; tests get a small stand-in (test/cloudflare-workers.ts).
export default defineConfig({
  resolve: {
    alias: { "cloudflare:workers": fileURLToPath(new URL("./test/cloudflare-workers.ts", import.meta.url)) },
  },
  test: {
    include: ["test/**/*.test.ts", "src/**/*.test.ts"],
  },
});
