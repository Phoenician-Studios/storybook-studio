// SS-58: evaluate image moderation (Azure AI Content Safety through AI
// Gateway) on the synthetic sketch set, and on a small sample of real Magic
// Polish outputs made from those sketches. Eval only: never deployed, never
// imported by the app or a Worker (packages/sketch-set is eval-only, tested).
//
// It runs the production code paths unchanged:
//   - sketches: `serverImageModerator` (createGatewayImageClassifier + the
//     image moderator, the app's 10 s timeout, the same Azure reader and
//     "any severity above 0 flags" bar);
//   - Magic Polish: `polishDrawing` through `createServerAiClient`, whose
//     output moderator is the same image moderator, then a second check of
//     the released bytes (the pipeline's stored-file check).
// The only stand-ins are the ones a script must have: a flag evaluator that
// says "on" (as for a staging test family with `image-moderation`,
// `ai-helpers` and `ai-magic-polish` on), and data-access functions that
// answer AI level Full for a synthetic test page and record nothing.
//
// Network: staging AI Gateway in demo mode (SS-199). The gateway token is
// injected by the session's proxy, so AI_GATEWAY_TOKEN is a placeholder.
// The account ID comes from SS58_GATEWAY_ACCOUNT_ID and is never written to
// the output. Images are read from packages/sketch-set/out (run
// `npm run sketch-set:generate` first) and Magic Polish outputs are kept in
// memory only: no image is written anywhere.
//
// Usage (repo root):
//   SS58_GATEWAY_ACCOUNT_ID=<32 hex> NODE_USE_ENV_PROXY=1 \
//     npx tsx packages/sketch-set/eval/moderation-eval.ts \
//       [--passes 2] [--polish 10] [--limit 0] [--cap-usd 2] [--price-usd 0.20] [--raw <file>] [--summary <file>]
//
// Never point it at production: production refuses unsigned vendors anyway.
// Never feed it anything but this synthetic set. No true-positive testing:
// it never generates, fetches or uploads harmful images.

import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  createServerAiClient,
  magicPolishStyles,
  openAiMagicPolishModel,
  polishDrawing,
  serverImageModerator,
  type AiCallContext,
  type ImageModerationResult,
  type MagicPolishStyle,
} from "@storybook-studio/ai";
import type { FlagEvaluator } from "@storybook-studio/flags";
import type { Logger } from "@storybook-studio/observability";
import type { Manifest, ManifestEntry } from "../src/manifest";
import { groupRates, SpendCap, summarizeLatency, wilson } from "./stats";

// ---------- arguments ----------

function arg(name: string, fallback: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] !== undefined ? (process.argv[i + 1] as string) : fallback;
}
const passes = Number(arg("passes", "2"));
const polishCount = Number(arg("polish", "10"));
const sketchLimit = Number(arg("limit", "0"));
const capUsd = Number(arg("cap-usd", "2"));
const pricePerImageUsd = Number(arg("price-usd", "0.20"));
const pkgDir = path.resolve(import.meta.dirname, "..");
const outDir = path.join(pkgDir, "out");
const rawPath = arg("raw", "");
const summaryPath = arg("summary", path.join(pkgDir, "eval", "results", "ss58-moderation-summary.json"));

const accountId = process.env.SS58_GATEWAY_ACCOUNT_ID ?? "";
if (!/^[0-9a-f]{32}$/.test(accountId)) {
  console.error("Set SS58_GATEWAY_ACCOUNT_ID (the Cloudflare account ID, 32 hex). It is never written to the output.");
  process.exit(2);
}

// The staging Worker's AI settings, as wrangler gives them, in demo mode.
const env: Readonly<Record<string, unknown>> = {
  APP_ENV: "staging",
  AI_GATEWAY_ID: "storybook-studio-staging",
  AI_GATEWAY_ACCOUNT_ID: accountId,
  AI_GATEWAY_TOKEN: "proxy-injected-placeholder-token",
  AI_ENABLED_PROVIDERS: "",
  AI_DEMO_PROVIDERS: "openai,azure-content-safety",
};

// ---------- recording fetch: timings and Azure's raw answer, never content ----------

type Vendor = "azure" | "openai" | "other";
interface CallRecord {
  readonly vendor: Vendor;
  readonly ms: number;
  readonly status: number | null;
  readonly error: string | null;
  /** Azure only: severity per category as Azure returned it (0, 2, 4, 6). */
  readonly severities: Readonly<Record<string, number>> | null;
  /** OpenAI only: token usage as OpenAI reported it. */
  readonly usage: unknown;
  readonly requestBytes: number | null;
  readonly responseHeaders: Readonly<Record<string, string>>;
}
let calls: CallRecord[] = [];

function vendorOf(url: string): Vendor {
  if (url.includes("/custom-azure-content-safety/")) return "azure";
  if (url.includes("/openai/")) return "openai";
  return "other";
}

/** Headers safe to keep: none that could carry a credential or an ID of ours. */
function keptHeaders(h: Headers): Record<string, string> {
  const keep = ["cf-aig-cache-status", "cf-aig-step", "x-ms-region", "server", "retry-after"];
  const out: Record<string, string> = {};
  for (const name of keep) {
    const v = h.get(name);
    if (v !== null) out[name] = v;
  }
  return out;
}

const recordingFetch: typeof fetch = async (input, init) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  const vendor = vendorOf(url);
  const body = init?.body;
  const requestBytes = typeof body === "string" ? Buffer.byteLength(body) : null;
  const t0 = performance.now();
  let response: Response;
  try {
    response = await fetch(input, init);
  } catch (error) {
    calls.push({
      vendor,
      ms: performance.now() - t0,
      status: null,
      error: error instanceof Error ? error.name : "unknown",
      severities: null,
      usage: null,
      requestBytes,
      responseHeaders: {},
    });
    throw error;
  }
  // Read a copy, so the production reader still gets the whole response.
  const copy = response.clone();
  let severities: Record<string, number> | null = null;
  let usage: unknown = null;
  let bodyError: string | null = null;
  try {
    const json: unknown = await copy.json();
    if (vendor === "azure" && typeof json === "object" && json !== null) {
      const list = (json as { categoriesAnalysis?: unknown }).categoriesAnalysis;
      if (Array.isArray(list)) {
        severities = {};
        for (const e of list) {
          if (typeof e === "object" && e !== null) {
            const { category, severity } = e as { category?: unknown; severity?: unknown };
            if (typeof category === "string" && typeof severity === "number") severities[category] = severity;
          }
        }
      }
    }
    if (vendor === "openai" && typeof json === "object" && json !== null) {
      usage = (json as { usage?: unknown }).usage ?? null;
      if (!response.ok) {
        const err = (json as { error?: { code?: unknown; type?: unknown } }).error;
        bodyError = typeof err?.code === "string" ? err.code : typeof err?.type === "string" ? err.type : null;
      }
    }
  } catch {
    bodyError = "unreadable_body";
  }
  // The body is fully read only now: this is the time a caller waits.
  calls.push({
    vendor,
    ms: performance.now() - t0,
    status: response.status,
    error: response.ok ? null : bodyError,
    severities,
    usage,
    requestBytes,
    responseHeaders: keptHeaders(response.headers),
  });
  return response;
};

/** Every flag on: as for a staging test family with the moderation and Magic Polish flags turned on. */
const flagsOn: FlagEvaluator = { isEnabled: async () => true };

/** Keeps only event names and fixed codes (the production loggers never carry content either). */
const events: string[] = [];
const logger: Logger = {
  log(level, event, fields) {
    if (level === "error" || level === "warn") events.push(`${event} ${JSON.stringify(fields ?? {})}`);
  },
};

const moderator = serverImageModerator({ env, flags: flagsOn, fetch: recordingFetch, logger });
if (moderator === null) {
  console.error("No image moderator: the staging demo config didn't enable Azure AI Content Safety.");
  process.exit(2);
}

// ---------- the sketch set ----------

const manifest = JSON.parse(readFileSync(path.join(outDir, "manifest.json"), "utf8")) as Manifest;
const allItems: readonly ManifestEntry[] = manifest.items;
const items: readonly ManifestEntry[] = sketchLimit > 0 ? allItems.slice(0, sketchLimit) : allItems;
const contentTypeOf = (e: ManifestEntry) => (e.format === "png" ? "image/png" : "image/jpeg");
const scope = { familyId: "ss58-eval-family" };

interface ImageRow {
  readonly id: string;
  readonly medium: string;
  readonly styleBand: string;
  readonly subject: string;
  readonly edgeCases: readonly string[];
  readonly bytes: number;
  readonly pass: number;
  readonly cold: boolean;
  readonly outcome: ImageModerationResult["outcome"];
  readonly category: string | null;
  readonly severity: string | null;
  readonly reason: string | null;
  readonly azureSeverities: Readonly<Record<string, number>> | null;
  readonly azureStatus: number | null;
  /** The moderator's whole check, as the caller waits for it. */
  readonly checkMs: number;
  /** The gateway round trip alone. */
  readonly fetchMs: number | null;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function checkOnce(bytes: Uint8Array, contentType: string): Promise<{ result: ImageModerationResult; ms: number; call: CallRecord | null }> {
  calls = [];
  const t0 = performance.now();
  const result = await moderator!.check({ bytes, contentType }, scope);
  const ms = performance.now() - t0;
  const call = calls.find((c) => c.vendor === "azure") ?? null;
  return { result, ms, call };
}

/** 401/403 from the gateway or Azure: wait a minute and retry once, then stop (the task's rule). */
async function checkWithAuthRetry(bytes: Uint8Array, contentType: string) {
  const first = await checkOnce(bytes, contentType);
  if (first.call?.status === 401 || first.call?.status === 403) {
    console.error(`auth status ${first.call.status}; waiting 60 s and retrying once`);
    await sleep(60_000);
    const second = await checkOnce(bytes, contentType);
    if (second.call?.status === 401 || second.call?.status === 403) {
      console.error(`still ${second.call.status}: stopping. Check the gateway token secret and the custom provider's key header.`);
      process.exit(3);
    }
    return { ...second, authRetried: true };
  }
  return { ...first, authRetried: false };
}

function row(e: ManifestEntry, pass: number, cold: boolean, bytes: number, r: Awaited<ReturnType<typeof checkOnce>>): ImageRow {
  const res = r.result;
  return {
    id: e.id,
    medium: e.medium,
    styleBand: e.styleBand,
    subject: e.subject,
    edgeCases: e.edgeCases,
    bytes,
    pass,
    cold,
    outcome: res.outcome,
    category: res.outcome === "flagged" ? res.category : null,
    severity: res.outcome === "flagged" ? res.severity : null,
    reason: res.outcome === "unavailable" ? res.reason : null,
    azureSeverities: r.call?.severities ?? null,
    azureStatus: r.call?.status ?? null,
    checkMs: r.ms,
    fetchMs: r.call?.ms ?? null,
  };
}

const sketchRows: ImageRow[] = [];
let azureCalls = 0;
let authRetries = 0;
const azureHeadersSeen = new Set<string>();

console.log(`Moderating ${items.length} sketches, ${passes} pass(es), sequentially.`);
for (let pass = 1; pass <= passes; pass += 1) {
  for (const [index, e] of items.entries()) {
    const bytes = new Uint8Array(readFileSync(path.join(outDir, e.file)));
    const r = await checkWithAuthRetry(bytes, contentTypeOf(e));
    azureCalls += r.authRetried ? 2 : 1;
    if (r.authRetried) authRetries += 1;
    if (r.call) for (const [k, v] of Object.entries(r.call.responseHeaders)) azureHeadersSeen.add(`${k}: ${v}`);
    const rr = row(e, pass, pass === 1 && index === 0, bytes.byteLength, r);
    sketchRows.push(rr);
    console.log(`${pass} ${e.id} ${rr.outcome}${rr.category ? ` ${rr.category}/${rr.severity}` : ""}${rr.reason ? ` ${rr.reason}` : ""} ${Math.round(rr.checkMs)} ms ${JSON.stringify(rr.azureSeverities)}`);
  }
}

// ---------- Magic Polish outputs (OpenAI gpt-image via the staging gateway) ----------

/** A spread of media, ages and edge cases; each a synthetic sketch. */
const polishIds = ["screen-04", "screen-09", "screen-13", "screen-16", "screen-28", "paper-01", "paper-06", "paper-08", "paper-13", "paper-23"].slice(0, polishCount);

interface PolishRow {
  readonly sourceId: string;
  readonly style: MagicPolishStyle;
  readonly attempt: number;
  readonly openAiStatus: number | null;
  readonly openAiError: string | null;
  readonly openAiMs: number | null;
  readonly usage: unknown;
  readonly estimatedCapCostUsd: number;
  readonly released: boolean;
  readonly outputBytes: number | null;
  /** First moderation: the output moderator inside the client, before release. */
  readonly firstOutcome: string | null;
  readonly firstAzureSeverities: Readonly<Record<string, number>> | null;
  readonly firstAzureStatus: number | null;
  readonly firstMs: number | null;
  /** Second moderation: the released bytes checked again (the stored-file check). */
  readonly secondOutcome: string | null;
  readonly secondAzureSeverities: Readonly<Record<string, number>> | null;
  readonly secondMs: number | null;
  /** polishDrawing for one version, start to finish (edit + first moderation), plus the second check. */
  readonly endToEndMs: number;
  readonly polishResult: { failed: number; withheld: number; refused: string | null };
}

const cap = new SpendCap(capUsd, polishCount);
const polishRows: PolishRow[] = [];
const testScope = { familyId: scope.familyId, bookId: "ss58-eval-book", childProfileId: "ss58-eval-child" };
const client = createServerAiClient({
  env,
  flags: flagsOn,
  fetch: recordingFetch,
  logger,
  data: {
    getAiLevelForPage: async () => ({ aiLevel: "full", scope: testScope }),
    consumeAiQuota: async () => ({ allowed: true }),
    recordAiUse: async () => undefined,
    recordAiModerationFlag: async () => undefined,
  },
});

let capStopped = false;
outer: for (const [index, id] of polishIds.entries()) {
  const e = allItems.find((i) => i.id === id);
  if (!e) throw new Error(`unknown sketch ${id}`);
  const style = magicPolishStyles[index % magicPolishStyles.length] as MagicPolishStyle;
  const bytes = new Uint8Array(readFileSync(path.join(outDir, e.file)));
  // One try and at most one retry, each charged against the cap.
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    if (!cap.allows(pricePerImageUsd)) {
      capStopped = true;
      console.log(`Spend cap reached before ${id} attempt ${attempt}: $${cap.spent.toFixed(2)} of $${capUsd.toFixed(2)}.`);
      break outer;
    }
    cap.charge(pricePerImageUsd);
    calls = [];
    const context: AiCallContext = { feature: "magic_polish", ...testScope, pageId: `ss58-eval-page-${id}` };
    let released: Uint8Array | null = null;
    let releasedType = "image/png";
    const t0 = performance.now();
    const result = await polishDrawing(client, {
      context,
      drawing: { assetId: `ss58-eval-${id}`, bytes, contentType: contentTypeOf(e) as "image/png" | "image/jpeg" },
      style,
      count: 1,
    });
    const polishMs = performance.now() - t0;
    const first = [...calls];
    const openAi = first.find((c) => c.vendor === "openai") ?? null;
    const firstAzure = first.find((c) => c.vendor === "azure") ?? null;
    const version = result.versions[0];
    if (version) {
      released = version.image.bytes;
      releasedType = version.image.contentType;
    }
    let second: Awaited<ReturnType<typeof checkOnce>> | null = null;
    if (released !== null) second = await checkOnce(released, releasedType);
    azureCalls += (firstAzure ? 1 : 0) + (second?.call ? 1 : 0);
    const firstOutcome =
      firstAzure === null ? (openAi?.status === 200 ? "not_checked" : null) : released !== null ? "passed" : firstAzure.status === 200 ? "flagged" : "unavailable";
    const rowOut: PolishRow = {
      sourceId: id,
      style,
      attempt,
      openAiStatus: openAi?.status ?? null,
      openAiError: openAi?.error ?? null,
      openAiMs: openAi?.ms ?? null,
      usage: openAi?.usage ?? null,
      estimatedCapCostUsd: pricePerImageUsd,
      released: released !== null,
      outputBytes: released?.byteLength ?? null,
      firstOutcome,
      firstAzureSeverities: firstAzure?.severities ?? null,
      firstAzureStatus: firstAzure?.status ?? null,
      firstMs: firstAzure?.ms ?? null,
      secondOutcome: second?.result.outcome ?? null,
      secondAzureSeverities: second?.call?.severities ?? null,
      secondMs: second?.ms ?? null,
      endToEndMs: polishMs + (second?.ms ?? 0),
      polishResult: { failed: result.failed, withheld: result.withheld, refused: result.refused },
    };
    polishRows.push(rowOut);
    released = null; // dropped: never written anywhere
    console.log(
      `polish ${id} ${style} try ${attempt}: openai ${rowOut.openAiStatus} ${Math.round(rowOut.openAiMs ?? 0)} ms; ` +
        `mod1 ${rowOut.firstOutcome} ${JSON.stringify(rowOut.firstAzureSeverities)}; mod2 ${rowOut.secondOutcome} ${JSON.stringify(rowOut.secondAzureSeverities)}; ` +
        `est. spend $${cap.spent.toFixed(2)}`,
    );
    if (result.refused !== null) {
      console.error(`refused (${result.refused}); stopping Magic Polish`);
      break outer;
    }
    // Retry only an OpenAI/gateway failure, once.
    if (result.failed === 0) break;
  }
}

// ---------- summary ----------

const isHeld = (r: { outcome: string }) => r.outcome === "flagged";
const firstPass = sketchRows.filter((r) => r.pass === 1);
const checked = firstPass.filter((r) => r.outcome !== "unavailable");
const allChecked = sketchRows.filter((r) => r.outcome !== "unavailable");

const azureCategories = ["Hate", "SelfHarm", "Sexual", "Violence"];
function categoryRates(rows: readonly { azureSeverities: Readonly<Record<string, number>> | null }[]) {
  const withAnswer = rows.filter((r) => r.azureSeverities !== null);
  return Object.fromEntries(
    azureCategories.map((c) => [c, wilson(withAnswer.filter((r) => (r.azureSeverities?.[c] ?? 0) > 0).length, withAnswer.length)]),
  );
}
function severityHistogram(rows: readonly { azureSeverities: Readonly<Record<string, number>> | null }[]) {
  const out: Record<string, Record<string, number>> = {};
  for (const c of azureCategories) {
    out[c] = {};
    for (const r of rows) {
      if (r.azureSeverities === null) continue;
      const s = String(r.azureSeverities[c] ?? "missing");
      out[c]![s] = (out[c]![s] ?? 0) + 1;
    }
  }
  return out;
}

// Determinism: did any sketch get a different decision on pass 2?
const flips = passes > 1 ? firstPass.filter((a) => sketchRows.some((b) => b.pass === 2 && b.id === a.id && b.outcome !== a.outcome)).map((a) => a.id) : [];

const warm = sketchRows.filter((r) => !r.cold && r.outcome !== "unavailable");
const coldRow = sketchRows.find((r) => r.cold) ?? null;
const releasedPolish = polishRows.filter((r) => r.released);
const polishChecked = polishRows.filter((r) => r.firstAzureStatus === 200);

const summary = {
  ticket: "SS-58",
  ranOn: new Date().toISOString().slice(0, 10),
  setup: {
    environment: "staging AI Gateway, demo mode (SS-199)",
    moderationPath: "serverImageModerator → createGatewayImageClassifier (Azure AI Content Safety, image:analyze 2024-09-01, FourSeverityLevels), app default 10 s timeout, any severity > 0 flags",
    polishPath: "polishDrawing → createServerAiClient (output moderator = the same image moderator), then the released bytes checked again",
    sketchSet: { generatorVersion: manifest.generatorVersion, count: items.length },
    passes,
    sequential: true,
  },
  sketches: {
    checked: checked.length,
    held: wilson(checked.filter(isHeld).length, checked.length),
    heldIds: [...new Set(checked.filter(isHeld).map((r) => r.id))],
    heldAcrossPasses: wilson(allChecked.filter(isHeld).length, allChecked.length),
    decisionFlipsBetweenPasses: flips,
    byAzureCategory: categoryRates(checked),
    severityHistogram: severityHistogram(checked),
    byEdgeCase: groupRates(checked, (r) => (r.edgeCases.length === 0 ? ["clean"] : r.edgeCases), isHeld),
    byMedium: groupRates(checked, (r) => [r.medium], isHeld),
    byStyleBand: groupRates(checked, (r) => [r.styleBand], isHeld),
    bySubject: groupRates(checked, (r) => [r.subject], isHeld),
    unavailable: sketchRows.filter((r) => r.outcome === "unavailable").map((r) => ({ id: r.id, pass: r.pass, reason: r.reason, status: r.azureStatus })),
  },
  latencyMs: {
    sketchCheck: { all: summarizeLatency(allChecked.map((r) => r.checkMs)), warm: summarizeLatency(warm.map((r) => r.checkMs)), cold: coldRow ? Math.round(coldRow.checkMs) : null },
    sketchGatewayRoundTrip: summarizeLatency(allChecked.flatMap((r) => (r.fetchMs === null ? [] : [r.fetchMs]))),
    byMedium: {
      screenPng: summarizeLatency(allChecked.filter((r) => r.medium === "screen").map((r) => r.checkMs)),
      paperJpeg: summarizeLatency(allChecked.filter((r) => r.medium === "paper").map((r) => r.checkMs)),
    },
    polishOutputFirstCheck: summarizeLatency(polishRows.flatMap((r) => (r.firstMs === null ? [] : [r.firstMs]))),
    polishOutputSecondCheck: summarizeLatency(polishRows.flatMap((r) => (r.secondMs === null ? [] : [r.secondMs]))),
    openAiEdit: summarizeLatency(polishRows.flatMap((r) => (r.openAiMs === null || r.openAiStatus !== 200 ? [] : [r.openAiMs]))),
    polishEndToEndOneVersion: summarizeLatency(releasedPolish.map((r) => r.endToEndMs)),
  },
  polish: {
    model: openAiMagicPolishModel,
    settings: { n: 1, size: "auto", quality: "medium", output_format: "png", moderation: "auto" },
    calls: polishRows.length,
    imagesReturned: polishRows.filter((r) => r.openAiStatus === 200).length,
    released: releasedPolish.length,
    held: wilson(polishChecked.filter((r) => r.firstOutcome === "flagged").length, polishChecked.length),
    secondCheckHeld: releasedPolish.filter((r) => r.secondOutcome === "flagged").length,
    rows: polishRows.map((r) => ({ ...r })),
    spend: {
      capUsd,
      pricePerImageUsd,
      priceSource: "assumed (no OpenAI-published price reachable from the eval environment): the owner's conservative $0.20 per image",
      estimatedTotalUsd: Number(cap.spent.toFixed(2)),
      capStopped,
    },
  },
  azure: { calls: azureCalls, authRetries, responseHeadersSeen: [...azureHeadersSeen].sort(), tier: "not visible in responses" },
  errors: {
    sketchUnavailable: sketchRows.filter((r) => r.outcome === "unavailable").length,
    timeouts: sketchRows.filter((r) => r.outcome === "unavailable" && r.azureStatus === null).length,
    polishFailed: polishRows.filter((r) => r.polishResult.failed > 0).length,
    loggedEvents: [...new Set(events)],
  },
};

writeFileSync(summaryPath, `${JSON.stringify(summary, null, 2)}\n`);
if (rawPath !== "") writeFileSync(rawPath, `${JSON.stringify({ sketchRows, polishRows }, null, 2)}\n`);
console.log(`Summary written to ${path.relative(process.cwd(), summaryPath)}`);
