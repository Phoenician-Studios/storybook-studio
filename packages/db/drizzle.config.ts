import { defineConfig } from "drizzle-kit";

// drizzle-kit only generates SQL migrations from the schema here. It never
// connects to a remote database: migrations are applied with Wrangler
// (`wrangler d1 migrations apply`), locally and, in CI, per environment (docs/environments.md).
// drizzle-kit needs a default export.
export default defineConfig({
  dialect: "sqlite",
  schema: "./src/schema/index.ts",
  out: "./migrations",
  strict: true,
  verbose: true,
});
