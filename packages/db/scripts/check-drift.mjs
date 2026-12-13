// Fails when src/schema has changes that no migration covers.
// Runs `drizzle-kit generate` against a temporary copy of migrations/, so the
// real folder is never touched, and checks that it would generate nothing.
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
// drizzle-kit wants paths relative to the working directory, so the scratch
// copy lives in the package (gitignored) rather than in the OS temp folder.
const work = join(root, ".drift-check");
rmSync(work, { recursive: true, force: true });
mkdirSync(work);
try {
  const out = join(work, "migrations");
  cpSync(join(root, "migrations"), out, { recursive: true });
  const config = join(work, "drizzle.config.json");
  writeFileSync(
    config,
    JSON.stringify({
      dialect: "sqlite",
      schema: "./src/schema/index.ts",
      out: "./.drift-check/migrations",
    }),
  );
  const before = readdirSync(out).filter((f) => f.endsWith(".sql")).length;
  execFileSync("npx", ["drizzle-kit", "generate", "--config", config, "--name", "drift_check"], {
    cwd: root,
    stdio: "inherit",
  });
  const after = readdirSync(out).filter((f) => f.endsWith(".sql")).length;
  if (after !== before) {
    console.error(
      "\nThe schema in src/schema has changes with no migration. Run `npm run db:generate` and commit the new migration.",
    );
    process.exitCode = 1;
  } else {
    console.log("Schema and migrations are in sync.");
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}
