import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { drawPagePictures, pagePictureModel, pagePictureSize, type PagePictureReference } from "../../src/pagePicture";
import { createServerAiClient } from "../../src/wiring";
import { openLedger } from "../live/ledger";
import { pagePictureBooks } from "./cases";

// The live page picture test (SS-237). NOT in CI and never deployed: run by
// hand, with made-up stories only, against the staging AI Gateway in demo mode
// (SS-199). It runs the production client, image moderation included. The
// access check, quota and records are stand-ins, because a script has no D1.
// From the repo root:
//   SPEND_LEDGER=<file outside the repo> PICTURES_DIR=<folder outside the repo> \
//     AI_GATEWAY_ACCOUNT_ID=<id> NODE_USE_ENV_PROXY=1 \
//     npm run eval:page-picture --workspace packages/ai
// LIVE_ONLY=pip runs the books whose first page's ID starts with it. The
// pictures go to PICTURES_DIR to look at; only the summary is kept in the repo.

/** Counted per picture, well over what a medium-quality one should cost: the vendor's price isn't in its answer. */
const countedUsdPerPicture = 0.2;
const spendCapUsd = 3;

const { SPEND_LEDGER: ledgerPath, PICTURES_DIR: picturesDir, AI_GATEWAY_ACCOUNT_ID: accountId, LIVE_ONLY: only } = process.env;
if (!ledgerPath || !picturesDir || !accountId) throw new Error("Set SPEND_LEDGER, PICTURES_DIR and AI_GATEWAY_ACCOUNT_ID.");
mkdirSync(picturesDir, { recursive: true });
const ledger = openLedger(ledgerPath);
process.once("exit", ledger.release);
let spent = ledger.spent;

const scope = { familyId: "fam_eval", childProfileId: null, bookId: "book_eval" };
const client = createServerAiClient({
  env: {
    APP_ENV: "staging",
    AI_GATEWAY_ID: "storybook-studio-staging",
    AI_GATEWAY_ACCOUNT_ID: accountId,
    // A placeholder the session's proxy replaces with the real gateway token.
    AI_GATEWAY_TOKEN: "proxy-injected-placeholder-token",
    AI_ENABLED_PROVIDERS: "",
    AI_DEMO_PROVIDERS: "openai,azure-content-safety",
  },
  flags: { isEnabled: async () => true },
  data: {
    getAiLevelForPage: async () => ({ aiLevel: "full", scope }),
    consumeAiQuota: async () => ({ allowed: true }),
    recordAiUse: async () => undefined,
    recordAiModerationFlag: async () => undefined,
  },
});

const results: unknown[] = [];
for (const book of pagePictureBooks) {
  if (only && !book[0]?.id.startsWith(only)) continue;
  let reference: PagePictureReference | null = null;
  for (const { id, box, source } of book) {
    if (spent + countedUsdPerPicture > spendCapUsd) throw new Error("Stopped: the spend cap could be passed");
    spent += countedUsdPerPicture;
    ledger.save(spent);
    const startedAt = performance.now();
    const out = await drawPagePictures(client, { context: { ...scope, pageId: "page_eval", feature: "page_picture" }, source, box, reference, count: 1 });
    const latencyMs = Math.round(performance.now() - startedAt);
    const version = out.kind === "made" ? out.versions[0] : undefined;
    const outcome = out.kind === "no_call" ? out.reason : version ? "released" : (out.refused ?? (out.withheld > 0 ? "withheld" : "failed"));
    results.push({ id, size: pagePictureSize(box), withReference: reference !== null, outcome, bytes: version?.image.bytes.byteLength ?? null, latencyMs });
    process.stdout.write(`${id}: ${outcome} ${pagePictureSize(box)} ${version?.image.bytes.byteLength ?? 0} bytes, ${latencyMs} ms\n`);
    if (version) {
      writeFileSync(join(picturesDir, `${id}.jpg`), version.image.bytes);
      reference ??= version.image;
    }
  }
}

const summary = join(dirname(fileURLToPath(import.meta.url)), "results", "summary.json");
if (!only) {
  mkdirSync(dirname(summary), { recursive: true });
  writeFileSync(summary, `${JSON.stringify({ feature: "page_picture", ranAt: new Date().toISOString(), model: pagePictureModel, gateway: "staging, demo mode (SS-199)", results }, null, 2)}\n`);
}
