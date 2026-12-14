import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { deadLetterQueueName, deadLetterSettings, environments, queueName, queueNames, queueSettings, retentionCron, type Environment } from "../src/queues";

// wrangler.jsonc must match src/queues.ts, the single source of truth for the
// job queues (SS-33): consumers, retries, DLQs, the cron, and apps/web's producers.

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..", "..", "..");

/** Parse JSONC: drop comments outside strings and trailing commas. */
function readJsonc(file: string): unknown {
  const src = readFileSync(file, "utf8");
  let out = "";
  let inString = false;
  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    const next = src[i + 1];
    if (inString) {
      out += ch;
      if (ch === "\\") {
        out += next ?? "";
        i += 1;
      } else if (ch === '"') inString = false;
    } else if (ch === '"') {
      inString = true;
      out += ch;
    } else if (ch === "/" && next === "/") {
      while (i < src.length && src[i] !== "\n") i += 1;
      out += "\n";
    } else if (ch === "/" && next === "*") {
      i = src.indexOf("*/", i + 2) + 1;
    } else out += ch;
  }
  return JSON.parse(out.replace(/,(\s*[}\]])/g, "$1"));
}

interface Consumer {
  queue: string;
  max_batch_size?: number;
  max_batch_timeout?: number;
  max_retries?: number;
  retry_delay?: number;
  max_concurrency?: number;
  dead_letter_queue?: string;
}
interface Producer {
  binding: string;
  queue: string;
}
interface WorkerConfig {
  name: string;
  triggers?: { crons?: string[] };
  queues?: { producers?: Producer[]; consumers?: Consumer[] };
  d1_databases?: unknown[];
  r2_buckets?: unknown[];
  env?: Record<string, WorkerConfig>;
}

const jobs = readJsonc(path.join(repoRoot, "workers/jobs/wrangler.jsonc")) as WorkerConfig;
const web = readJsonc(path.join(repoRoot, "apps/web/wrangler.jsonc")) as WorkerConfig;

function forEnv(config: WorkerConfig, env: Environment): WorkerConfig {
  if (env === "local") return config;
  const section = config.env?.[env];
  if (section === undefined) throw new Error(`missing env ${env}`);
  return section;
}

describe.each(environments)("wrangler config: %s", (env) => {
  const cfg = forEnv(jobs, env);

  it("names the jobs Worker per environment", () => {
    expect(cfg.name).toBe(`storybook-studio-jobs-${env}`);
  });

  it("consumes every job queue with its retries and dead-letter queue", () => {
    for (const name of queueNames) {
      const s = queueSettings[name];
      const consumer = cfg.queues?.consumers?.find((c) => c.queue === queueName(env, name));
      expect(consumer, name).toEqual({
        queue: queueName(env, name),
        max_batch_size: s.maxBatchSize,
        max_batch_timeout: s.maxBatchTimeout,
        max_retries: s.maxRetries,
        retry_delay: s.retryDelaySeconds,
        max_concurrency: s.maxConcurrency,
        dead_letter_queue: deadLetterQueueName(env, name),
      });
    }
  });

  it("consumes every dead-letter queue (for the alert), with no DLQ of its own", () => {
    for (const name of queueNames) {
      const consumer = cfg.queues?.consumers?.find((c) => c.queue === deadLetterQueueName(env, name));
      expect(consumer, name).toEqual({
        queue: deadLetterQueueName(env, name),
        max_batch_size: deadLetterSettings.maxBatchSize,
        max_batch_timeout: deadLetterSettings.maxBatchTimeout,
        max_retries: deadLetterSettings.maxRetries,
        retry_delay: deadLetterSettings.retryDelaySeconds,
        max_concurrency: deadLetterSettings.maxConcurrency,
      });
    }
    expect(cfg.queues?.consumers).toHaveLength(queueNames.length * 2);
  });

  it("runs the nightly retention cron and can send to the retention queue", () => {
    expect(cfg.triggers?.crons).toEqual([retentionCron]);
    expect(cfg.queues?.producers).toEqual([{ binding: "RETENTION_QUEUE", queue: queueName(env, "retention") }]);
  });

  it("has no D1 or R2 binding yet (data goes through @storybook-studio/db/access)", () => {
    expect(cfg.d1_databases).toBeUndefined();
    expect(cfg.r2_buckets).toBeUndefined();
  });

  it("apps/web produces to this environment's job queues only", () => {
    const producers = forEnv(web, env).queues?.producers ?? [];
    expect(producers).toEqual(
      (["print-render", "vendor-submit", "ai-jobs"] as const).map((name) => ({ binding: queueSettings[name].producerBinding, queue: queueName(env, name) })),
    );
  });
});
