import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { magicPolishStyles as aiStyles } from "@storybook-studio/ai";
import { magicPolishStyles as dbStyles } from "@storybook-studio/db/access";
import { createFamilyKeyer, createFlagEvaluator, createInMemoryFlagProvider, type FlagEvaluator } from "@storybook-studio/flags";
import { getPlatformProxy } from "wrangler";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { JobContext } from "../consumer";
import { aiJob } from "../messages";
import type { Env, MediaR2Binding } from "../runtime";
import { memoryLogger } from "../../test/helpers";
import { aiActor, createAiJobHandler, MagicPolishRetryError } from "./ai-jobs";

// Authorization test for the Magic Polish job (SS-83), on a local D1 and R2
// from this Worker's wrangler.jsonc (Miniflare, in memory). The gateway is a
// fake `fetch` that answers OpenAI's image edit and Azure AI Content Safety
// with synthetic bytes: no real call, no real drawing. The job acts as the
// `ai` system actor. Allowed: a Full child's request on staging in demo mode
// makes 3 moderated, logged versions, held until their stored files pass.
// Denied: a family without ai_features, a child below Full, production
// (unsigned OpenAI), a flag off. Cross-family: each family's request runs
// for that family only. Synthetic data only.

const here = path.dirname(fileURLToPath(import.meta.url));
const workerRoot = path.resolve(here, "..", "..");
const migrationsDir = path.resolve(workerRoot, "..", "..", "packages", "db", "migrations");

interface D1Like {
  prepare(sql: string): { bind(...values: unknown[]): { run(): Promise<unknown>; all(): Promise<{ results: unknown[] }> }; run(): Promise<unknown> };
}

let db: D1Like;
let media: MediaR2Binding;
let dispose: () => Promise<void>;

const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 9, 9, 9]);
/** The model answers with JPEG (SS-202). */
const polished = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 4, 4, 4, 4]);
const editAnswer = (bytes: Uint8Array) => Response.json({ data: [{ b64_json: Buffer.from(bytes).toString("base64") }] });
const quiet = { log: () => {} };
const allFlags = ["ai-helpers", "ai-magic-polish", "ai-page-picture", "image-moderation"];

async function flagsWith(on: readonly string[]): Promise<FlagEvaluator> {
  const rules = Object.fromEntries(on.map((f) => [f, true]));
  return createFlagEvaluator({
    provider: createInMemoryFlagProvider(rules),
    familyKeyer: await createFamilyKeyer("synthetic-test-secret-that-is-long-enough-0123456789"),
    environment: "staging",
    logger: quiet,
  });
}

/** Staging in demo mode, with synthetic gateway secrets. */
function env(overrides: Partial<Env> = {}): Env {
  const unused = () => Promise.reject(new Error("unused"));
  return {
    APP_ENV: "staging",
    RETENTION_QUEUE: { send: () => Promise.resolve() },
    BOOK_ROOM: { idFromName: () => { throw new Error("unused"); }, get: () => { throw new Error("unused"); } },
    DB: db,
    BACKUPS: { put: unused, list: unused, delete: unused },
    MEDIA: media,
    AI_GATEWAY_ID: "storybook-studio-staging",
    AI_GATEWAY_ACCOUNT_ID: "0123456789abcdef0123456789abcdef",
    AI_GATEWAY_TOKEN: "synthetic-gateway-token-not-real",
    AI_ENABLED_PROVIDERS: "",
    AI_DEMO_PROVIDERS: "openai,azure-content-safety",
    ...overrides,
  };
}

/** The fake gateway: OpenAI's edit returns a synthetic image; Azure says every category is 0 (or `flag`). */
function fakeGateway(opts: { openai?: () => Response; azureSeverity?: number; azure?: (n: number) => Response | null } = {}) {
  let azureCalls = 0;
  const calls: { provider: string; body: unknown }[] = [];
  const fn = (async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url);
    if (u.includes("/openai/v1/images/edits") || u.includes("/openai/v1/images/generations")) {
      calls.push({ provider: "openai", body: init?.body });
      return opts.openai ? opts.openai() : Response.json({ data: [{ b64_json: btoa(String.fromCharCode(...polished)) }] });
    }
    if (u.includes("/custom-azure-content-safety/")) {
      calls.push({ provider: "azure", body: init?.body });
      azureCalls += 1;
      const answer = opts.azure?.(azureCalls) ?? null;
      if (answer !== null) return answer;
      const severity = opts.azureSeverity ?? 0;
      return Response.json({ categoriesAnalysis: ["Hate", "SelfHarm", "Sexual", "Violence"].map((category) => ({ category, severity: category === "Violence" ? severity : 0 })) });
    }
    throw new Error(`unexpected gateway call: ${u}`);
  }) as typeof fetch;
  return { calls, fetch: fn };
}

async function exec(sql: string, ...values: unknown[]) {
  await db.prepare(sql).bind(...values).run();
}

async function rows<T>(sql: string, ...values: unknown[]): Promise<T[]> {
  return (await db.prepare(sql).bind(...values).all()).results as T[];
}

let n = 0;
const uuid = (k: number) => `00000000-0000-4000-9000-${String(k).padStart(12, "0")}`;

/** A family (VPC and, unless told otherwise, ai_features), a Full child illustrating a page with a drawing, and a queued request. */
async function familyWithRequest(opts: { aiFeatures?: boolean; aiLevel?: "off" | "light" | "full" } = {}) {
  n += 1;
  const tag = String(n);
  const fam = `fam-mp${tag}`;
  const parent = `parent-mp${tag}`;
  const kid = `kid-mp${tag}`;
  const now = Date.now();
  await exec("INSERT INTO family (id, legal_hold, created_at, updated_at) VALUES (?, 0, ?, ?)", fam, now, now);
  await exec("INSERT INTO parent_user (id, family_id, role, name, email, email_verified, created_at, updated_at) VALUES (?, ?, 'owner', 'Synthetic Parent', ?, 1, ?, ?)", parent, fam, `${parent}@example.test`, now, now);
  for (const purpose of opts.aiFeatures === false ? ["vpc"] : ["vpc", "ai_features"]) {
    await exec(
      "INSERT INTO consent_record (id, family_id, parent_user_id, purpose, action, method, notice_version, recorded_at) VALUES (?, ?, ?, ?, 'granted', 'card_check', 'test-1', ?)",
      crypto.randomUUID(),
      fam,
      parent,
      purpose,
      now - 1000,
    );
  }
  await exec(
    "INSERT INTO child_profile (id, family_id, nickname, age_band, avatar, pin_hash, ai_level, created_at, updated_at) VALUES (?, ?, 'Kid MP', '5-8', 'avatar-fox', 'hash:synthetic', ?, 0, 0)",
    kid,
    fam,
    opts.aiLevel ?? "full",
  );
  const book = `book-mp${tag}`;
  await exec("INSERT INTO book (id, family_id, title, mode, status, last_edited_at, created_at, updated_at) VALUES (?, ?, 'Synthetic book', 'kid', 'draft', ?, ?, ?)", book, fam, now, now, now);
  await exec("INSERT INTO contributor (id, book_id, child_profile_id, role, created_at) VALUES (?, ?, ?, 'illustrator', ?)", `contrib-mp${tag}`, book, kid, now);
  const key = `media/${uuid(5000 + n)}`;
  await media.put(key, png.buffer, { httpMetadata: { contentType: "image/png" }, onlyIf: { etagDoesNotMatch: "*" } });
  const drawing = `drawing-mp${tag}`;
  await exec("INSERT INTO asset (id, family_id, book_id, kind, status, r2_key, content_type, byte_size, created_at) VALUES (?, ?, ?, 'drawing', 'ready', ?, 'image/png', ?, ?)", drawing, fam, book, key, png.byteLength, now);
  const page = `page-mp${tag}`;
  await exec(
    "INSERT INTO page (id, book_id, position, layout, text, drawing_asset_id, illustrator_contributor_id, created_at, updated_at) VALUES (?, ?, 0, 'picture_top', 'Synthetic page', ?, ?, ?, ?)",
    page,
    book,
    drawing,
    `contrib-mp${tag}`,
    now,
    now,
  );
  const requestId = uuid(n);
  await exec(
    "INSERT INTO magic_polish_request (id, family_id, book_id, page_id, source_asset_id, requested_by_child_profile_id, style, status, attempts, versions_saved, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 'close', 'queued', 0, 0, ?, ?)",
    requestId,
    fam,
    book,
    page,
    drawing,
    kid,
    now,
    now,
  );
  return { fam, book, page, drawing, kid, requestId };
}

const message = (aiRequestId: string) => aiJob.parse({ v: 1, jobId: crypto.randomUUID(), enqueuedAt: "2026-12-20T00:00:00.000Z", kind: "ai-jobs.run", aiRequestId });
const jobCtx = (e: Env, attempt = 1): JobContext & { log: ReturnType<typeof memoryLogger> } => ({ env: e, log: memoryLogger(), attempt });
/** The queue retries after a delay: a new quota window by then. */
const nextMinute = () => exec("DELETE FROM ai_quota_window");
const requestOf = async (id: string) => (await rows<{ status: string; attempts: number; versions_saved: number }>("SELECT status, attempts, versions_saved FROM magic_polish_request WHERE id = ?", id))[0];
const versionsOf = (page: string) =>
  rows<{ id: string; source_asset_id: string; chosen_at: number | null; moderation_status: string; created_by_child_profile_id: string }>(
    "SELECT v.id, v.source_asset_id, v.chosen_at, a.moderation_status, a.created_by_child_profile_id FROM ai_version v JOIN asset a ON a.id = v.asset_id WHERE v.page_id = ?",
    page,
  );

beforeAll(async () => {
  const proxy = await getPlatformProxy<{ DB: D1Like; MEDIA: MediaR2Binding }>({ configPath: path.join(workerRoot, "wrangler.jsonc"), persist: false });
  db = proxy.env.DB;
  media = proxy.env.MEDIA;
  dispose = () => proxy.dispose();
  for (const file of readdirSync(migrationsDir).filter((f) => f.endsWith(".sql")).sort()) {
    for (const statement of readFileSync(path.join(migrationsDir, file), "utf8").split("--> statement-breakpoint")) {
      if (statement.trim()) await db.prepare(statement).run();
    }
  }
}, 60_000);

afterAll(async () => {
  await dispose();
});

let flags: FlagEvaluator;
beforeEach(async () => {
  flags = await flagsWith(allFlags);
});

describe("ai-jobs handler: Magic Polish (SS-83)", () => {
  it("acts as the AI job, never another system job", () => {
    expect(aiActor).toEqual({ kind: "system", job: "ai" });
  });

  it("uses the same styles as the request row", () => {
    expect([...aiStyles]).toEqual([...dbStyles]);
  });

  it("allowed: makes 3 versions from the child's drawing, each moderated twice (output and stored file), logged and never chosen", async () => {
    const f = await familyWithRequest();
    const gateway = fakeGateway();
    const ctx = jobCtx(env());
    await createAiJobHandler({ fetch: gateway.fetch, flags: async () => flags })(message(f.requestId), ctx);

    expect(await requestOf(f.requestId)).toMatchObject({ status: "done", attempts: 1, versions_saved: 3 });
    const versions = await versionsOf(f.page);
    expect(versions).toHaveLength(3);
    for (const v of versions) expect(v).toMatchObject({ source_asset_id: f.drawing, chosen_at: null, moderation_status: "passed", created_by_child_profile_id: f.kid });
    // 3 image edits; each image checked by moderation before release and again once stored.
    expect(gateway.calls.filter((c) => c.provider === "openai")).toHaveLength(3);
    expect(gateway.calls.filter((c) => c.provider === "azure")).toHaveLength(6);
    // The only file sent to the image model is the child's drawing.
    for (const call of gateway.calls.filter((c) => c.provider === "openai")) {
      const file = (call.body as FormData).get("image") as File;
      expect(new Uint8Array(await file.arrayBuffer())).toEqual(png);
    }
    // Logged per book, as the child.
    const log = await rows<{ feature: string; actor_type: string; child_profile_id: string; provider: string }>("SELECT feature, actor_type, child_profile_id, provider FROM ai_use_log WHERE page_id = ?", f.page);
    expect(log).toHaveLength(3);
    for (const row of log) expect(row).toEqual({ feature: "magic_polish", actor_type: "child", child_profile_id: f.kid, provider: "openai" });
    // The original is untouched and still the page's picture.
    expect((await rows<{ d: string }>("SELECT drawing_asset_id AS d FROM page WHERE id = ?", f.page))[0]?.d).toBe(f.drawing);
    // No content in the logs.
    expect(JSON.stringify(ctx.log.entries)).not.toContain("b64");
  });

  it("is idempotent: a repeat delivery of a finished request does nothing", async () => {
    const f = await familyWithRequest();
    const handler = createAiJobHandler({ fetch: fakeGateway().fetch, flags: async () => flags });
    await handler(message(f.requestId), jobCtx(env()));
    const again = fakeGateway();
    await createAiJobHandler({ fetch: again.fetch, flags: async () => flags })(message(f.requestId), jobCtx(env()));
    expect(again.calls).toHaveLength(0);
    expect(await versionsOf(f.page)).toHaveLength(3);
  });

  it("denied: a family without ai_features consent is never run, and no call is made", async () => {
    const f = await familyWithRequest({ aiFeatures: false });
    const gateway = fakeGateway();
    const ctx = jobCtx(env());
    await createAiJobHandler({ fetch: gateway.fetch, flags: async () => flags })(message(f.requestId), ctx);
    expect(gateway.calls).toHaveLength(0);
    // Closed without being run (Codex review, PR #112), so the page can be asked again once consent is back.
    expect(await requestOf(f.requestId)).toMatchObject({ status: "failed", attempts: 0 });
    expect(ctx.log.entries.some((e) => e.event === "magic_polish.denied")).toBe(true);
    expect(await versionsOf(f.page)).toHaveLength(0);
  });

  it("an overlapping delivery leaves a request another run holds alone (Codex review, PR #112)", async () => {
    const f = await familyWithRequest();
    await exec("UPDATE magic_polish_request SET status = 'running', attempts = 1, run_id = 'other-run', lease_until = ? WHERE id = ?", Date.now() + 60_000, f.requestId);
    const gateway = fakeGateway();
    const ctx = jobCtx(env());
    await createAiJobHandler({ fetch: gateway.fetch, flags: async () => flags })(message(f.requestId), ctx);
    expect(gateway.calls).toHaveLength(0);
    expect(await requestOf(f.requestId)).toMatchObject({ status: "running", attempts: 1 });
    expect(ctx.log.entries.find((e) => e.event === "magic_polish.skipped")?.fields).toMatchObject({ reason: "in_progress" });
  });

  it("an unknown request ID is acked and nothing is called", async () => {
    const gateway = fakeGateway();
    await createAiJobHandler({ fetch: gateway.fetch, flags: async () => flags })(message(crypto.randomUUID()), jobCtx(env()));
    expect(gateway.calls).toHaveLength(0);
  });

  it("denied: a child below Full is refused on the server when the job runs", async () => {
    const f = await familyWithRequest({ aiLevel: "light" });
    const gateway = fakeGateway();
    await createAiJobHandler({ fetch: gateway.fetch, flags: async () => flags })(message(f.requestId), jobCtx(env()));
    expect(gateway.calls).toHaveLength(0);
    expect(await requestOf(f.requestId)).toMatchObject({ status: "failed" });
    expect(await versionsOf(f.page)).toHaveLength(0);
  });

  it("denied: the ai-magic-polish flag off refuses it", async () => {
    const f = await familyWithRequest();
    const gateway = fakeGateway();
    const off = await flagsWith(["ai-helpers", "image-moderation"]);
    await createAiJobHandler({ fetch: gateway.fetch, flags: async () => off })(message(f.requestId), jobCtx(env()));
    expect(gateway.calls).toHaveLength(0);
    expect(await requestOf(f.requestId)).toMatchObject({ status: "failed" });
  });

  it("denied: production never calls unsigned OpenAI, even with a demo list set", async () => {
    const f = await familyWithRequest();
    const gateway = fakeGateway();
    const production = env({ APP_ENV: "production", AI_GATEWAY_ID: "storybook-studio-production" });
    await createAiJobHandler({ fetch: gateway.fetch, flags: async () => flags })(message(f.requestId), jobCtx(production));
    expect(gateway.calls).toHaveLength(0);
    expect(await requestOf(f.requestId)).toMatchObject({ status: "failed" });
  });

  it("cross-family: each request runs for its own family, as its own child", async () => {
    const a = await familyWithRequest();
    const b = await familyWithRequest({ aiFeatures: false });
    const handler = createAiJobHandler({ fetch: fakeGateway().fetch, flags: async () => flags });
    await handler(message(a.requestId), jobCtx(env()));
    await handler(message(b.requestId), jobCtx(env()));
    expect(await versionsOf(a.page)).toHaveLength(3);
    expect(await versionsOf(b.page)).toHaveLength(0);
    const familiesTouched = await rows<{ family_id: string }>("SELECT DISTINCT family_id FROM ai_use_log WHERE page_id IN (?, ?)", a.page, b.page);
    expect(familiesTouched).toEqual([{ family_id: a.fam }]);
  });

  it("withholds a flagged image: nothing stored, the flag goes to the review queue", async () => {
    const f = await familyWithRequest();
    const gateway = fakeGateway({ azureSeverity: 4 });
    await createAiJobHandler({ fetch: gateway.fetch, flags: async () => flags })(message(f.requestId), jobCtx(env()));
    expect(await versionsOf(f.page)).toHaveLength(0);
    const flagsFiled = await rows<{ source: string; category: string; ai_feature: string }>("SELECT source, category, ai_feature FROM moderation_flag WHERE page_id = ?", f.page);
    expect(flagsFiled).toHaveLength(3);
    for (const flag of flagsFiled) expect(flag).toEqual({ source: "ai_output", category: "violence", ai_feature: "magic_polish" });
    expect(await requestOf(f.requestId)).toMatchObject({ status: "failed" });
  });

  it("stores Violence 2 as passed with its note, kept when the stored file's check is retried or finds nothing (SS-205)", async () => {
    const violence = (severity: number) =>
      Response.json({ categoriesAnalysis: ["Hate", "SelfHarm", "Sexual", "Violence"].map((category) => ({ category, severity: category === "Violence" ? severity : 0 })) });
    const f = await familyWithRequest();
    // The three outputs are noted before release; the first check of each stored file fails.
    const first = fakeGateway({ azure: (k) => (k <= 3 ? violence(2) : new Response("busy", { status: 503 })) });
    await expect(createAiJobHandler({ fetch: first.fetch, flags: async () => flags })(message(f.requestId), jobCtx(env()))).rejects.toBeInstanceOf(MagicPolishRetryError);
    const notes = () => rows<{ s: string; note: string | null }>("SELECT a.moderation_status AS s, a.moderation_note AS note FROM ai_version v JOIN asset a ON a.id = v.asset_id WHERE v.page_id = ?", f.page);
    expect(await notes()).toEqual(Array.from({ length: 3 }, () => ({ s: "held", note: "fantasy_violence" })));

    // The retry only checks the stored files again: even a 0 keeps what the parent must be told.
    const retry = fakeGateway({ azure: (k) => violence(k === 1 ? 0 : 2) });
    await createAiJobHandler({ fetch: retry.fetch, flags: async () => flags })(message(f.requestId), jobCtx(env(), 2));
    expect(retry.calls.map((c) => c.provider)).toEqual(["azure", "azure", "azure"]);
    expect(await notes()).toEqual(Array.from({ length: 3 }, () => ({ s: "passed", note: "fantasy_violence" })));
    expect(await rows("SELECT id FROM moderation_flag WHERE page_id = ?", f.page)).toHaveLength(0);
  });

  it("stores the model's JPEG as it is, and only bytes the vendor checked are ever passed (SS-202)", async () => {
    const f = await familyWithRequest();
    // Three different images, so each stored file can be matched to its own checks.
    const images = [1, 2, 3].map((k) => new Uint8Array([...polished, k]));
    let k = 0;
    const gateway = fakeGateway({ openai: () => editAnswer(images[k++]!) });
    const points: unknown[] = [];
    const ctx = jobCtx(env({ AI_METRICS: { writeDataPoint: (p) => void points.push(p) } }));
    await createAiJobHandler({ fetch: gateway.fetch, flags: async () => flags })(message(f.requestId), ctx);

    const checked = gateway.calls.filter((c) => c.provider === "azure").map((c) => (JSON.parse(c.body as string) as { image: { content: string } }).image.content);
    const files = await rows<{ r2_key: string; content_type: string; byte_size: number; moderation_status: string }>(
      "SELECT a.r2_key, a.content_type, a.byte_size, a.moderation_status FROM ai_version v JOIN asset a ON a.id = v.asset_id WHERE v.page_id = ?",
      f.page,
    );
    expect(files).toHaveLength(3);
    const storedImages: string[] = [];
    for (const file of files) {
      expect(file).toMatchObject({ content_type: "image/jpeg", byte_size: images[0]!.byteLength, moderation_status: "passed" });
      const object = (await media.get(file.r2_key)) as { readonly body: ReadableStream; readonly httpMetadata?: { readonly contentType?: string } } | null;
      expect(object?.httpMetadata?.contentType).toBe("image/jpeg");
      const stored = Buffer.from(await new Response(object!.body).arrayBuffer()).toString("base64");
      // The exact stored bytes went to the vendor twice: before release and once stored.
      expect(checked.filter((c) => c === stored)).toHaveLength(2);
      storedImages.push(stored);
    }
    expect(storedImages.sort()).toEqual(images.map((i) => Buffer.from(i).toString("base64")).sort());
    expect(ctx.log.entries.find((e) => e.event === "magic_polish.outputs")?.fields).toMatchObject({ outputSizes: { up_to_1mb: 3 } });
    expect(points).toEqual(Array.from({ length: 3 }, () => ({ indexes: ["ai.image_output"], blobs: ["ai.image_output", "staging", "magic_polish", "up_to_1mb", "released"], doubles: [1] })));
  });

  it("withholds outputs over 4 MB: never sent, stored, flagged or retried, a plain failure, and only the size bucket recorded (SS-202)", async () => {
    const f = await familyWithRequest();
    const big = new Uint8Array(4 * 1024 * 1024 + 1);
    big.set(polished);
    const gateway = fakeGateway({ openai: () => editAnswer(big) });
    const points: unknown[] = [];
    const ctx = jobCtx(env({ AI_METRICS: { writeDataPoint: (p) => void points.push(p) } }));
    // Resolves: the queue doesn't retry, so no more paid calls.
    await createAiJobHandler({ fetch: gateway.fetch, flags: async () => flags })(message(f.requestId), ctx);

    expect(gateway.calls.filter((c) => c.provider === "openai")).toHaveLength(3);
    expect(gateway.calls.filter((c) => c.provider === "azure")).toHaveLength(0);
    expect(await versionsOf(f.page)).toHaveLength(0);
    expect(await rows("SELECT id FROM moderation_flag WHERE page_id = ?", f.page)).toHaveLength(0);
    // The child sees the panel's friendly "failed" message; the status never says why.
    expect(await requestOf(f.requestId)).toMatchObject({ status: "failed", versions_saved: 0 });
    expect(ctx.log.entries.find((e) => e.event === "magic_polish.outputs")?.fields).toMatchObject({ outputSizes: { over_4mb: 3 } });
    expect(ctx.log.entries.find((e) => e.event === "magic_polish.finished")?.fields).toMatchObject({ shown: 0, withheld: 3 });
    expect(JSON.stringify(ctx.log.entries)).not.toContain(String(big.byteLength));
    expect(points).toEqual(Array.from({ length: 3 }, () => ({ indexes: ["ai.image_output"], blobs: ["ai.image_output", "staging", "magic_polish", "over_4mb", "withheld"], doubles: [1] })));
  });

  it("one output over 4 MB doesn't cost the child the others (SS-202)", async () => {
    const f = await familyWithRequest();
    const big = new Uint8Array(4 * 1024 * 1024 + 1);
    big.set(polished);
    let k = 0;
    const gateway = fakeGateway({ openai: () => editAnswer(k++ === 0 ? big : polished) });
    await createAiJobHandler({ fetch: gateway.fetch, flags: async () => flags })(message(f.requestId), jobCtx(env()));
    expect((await versionsOf(f.page)).map((v) => v.moderation_status)).toEqual(["passed", "passed"]);
    expect(await requestOf(f.requestId)).toMatchObject({ status: "done", versions_saved: 2 });
  });

  it("without image moderation on, no image is released, so none is stored", async () => {
    const f = await familyWithRequest();
    const noModeration = await flagsWith(["ai-helpers", "ai-magic-polish"]);
    await createAiJobHandler({ fetch: fakeGateway().fetch, flags: async () => noModeration })(message(f.requestId), jobCtx(env()));
    expect(await versionsOf(f.page)).toHaveLength(0);
  });

  it("retries a provider failure through the queue, then gives up on the last attempt", async () => {
    const f = await familyWithRequest();
    const failing = fakeGateway({ openai: () => new Response("busy", { status: 503 }) });
    const handler = createAiJobHandler({ fetch: failing.fetch, flags: async () => flags });
    await expect(handler(message(f.requestId), jobCtx(env(), 1))).rejects.toBeInstanceOf(MagicPolishRetryError);
    expect(await requestOf(f.requestId)).toMatchObject({ status: "running", attempts: 1 });
    await nextMinute();
    await expect(handler(message(f.requestId), jobCtx(env(), 2))).rejects.toBeInstanceOf(MagicPolishRetryError);
    await nextMinute();
    await handler(message(f.requestId), jobCtx(env(), 3));
    expect(await requestOf(f.requestId)).toMatchObject({ status: "failed", attempts: 3 });
  });

  it("a full quota this minute is retried, not given up", async () => {
    const f = await familyWithRequest();
    await exec(
      "INSERT INTO ai_quota_window (id, family_id, child_profile_id, scope, subject_id, window_start, units) VALUES (?, ?, ?, 'child', ?, ?, 20)",
      crypto.randomUUID(),
      f.fam,
      f.kid,
      f.kid,
      Math.floor(Date.now() / 60_000) * 60_000,
    );
    const gateway = fakeGateway();
    const handler = createAiJobHandler({ fetch: gateway.fetch, flags: async () => flags });
    await expect(handler(message(f.requestId), jobCtx(env(), 1))).rejects.toBeInstanceOf(MagicPolishRetryError);
    expect(gateway.calls).toHaveLength(0);
    await nextMinute();
    await handler(message(f.requestId), jobCtx(env(), 2));
    expect(await requestOf(f.requestId)).toMatchObject({ status: "done", versions_saved: 3 });
  });

  it("a stored version whose check was unavailable is checked again by the retry, never counted or regenerated (Codex review, PR #112)", async () => {
    const f = await familyWithRequest();
    // First run: each image passes the client's check, but the stored-file checks (after the 3 output checks) are down.
    const first = fakeGateway({ azure: (n) => (n > 3 ? new Response("unavailable", { status: 503 }) : null) });
    const handler = createAiJobHandler({ fetch: first.fetch, flags: async () => flags });
    await expect(handler(message(f.requestId), jobCtx(env(), 1))).rejects.toBeInstanceOf(MagicPolishRetryError);
    expect((await versionsOf(f.page)).map((v) => v.moderation_status)).toEqual(["held", "held", "held"]);
    expect(await requestOf(f.requestId)).toMatchObject({ status: "running", versions_saved: 3 });

    // The retry checks the held files again and makes no new image.
    await nextMinute();
    const second = fakeGateway();
    await createAiJobHandler({ fetch: second.fetch, flags: async () => flags })(message(f.requestId), jobCtx(env(), 2));
    expect(second.calls.filter((c) => c.provider === "openai")).toHaveLength(0);
    expect(second.calls.filter((c) => c.provider === "azure")).toHaveLength(3);
    expect((await versionsOf(f.page)).map((v) => v.moderation_status)).toEqual(["passed", "passed", "passed"]);
    expect(await requestOf(f.requestId)).toMatchObject({ status: "done" });
  });

  it("on the last attempt, versions still held don't count: no version shown means failed", async () => {
    const f = await familyWithRequest();
    const down = fakeGateway({ azure: (n) => (n > 3 ? new Response("unavailable", { status: 503 }) : null) });
    await createAiJobHandler({ fetch: down.fetch, flags: async () => flags })(message(f.requestId), jobCtx(env(), 3));
    expect(await requestOf(f.requestId)).toMatchObject({ status: "failed" });
  });

  it("a retry makes only the missing versions", async () => {
    const f = await familyWithRequest();
    let k = 0;
    const flaky = fakeGateway({ openai: () => (k++ < 2 ? new Response("busy", { status: 502 }) : Response.json({ data: [{ b64_json: btoa(String.fromCharCode(...polished)) }] })) });
    const handler = createAiJobHandler({ fetch: flaky.fetch, flags: async () => flags });
    await expect(handler(message(f.requestId), jobCtx(env(), 1))).rejects.toBeInstanceOf(MagicPolishRetryError);
    expect(await requestOf(f.requestId)).toMatchObject({ versions_saved: 1 });
    await nextMinute();
    await handler(message(f.requestId), jobCtx(env(), 2));
    expect(await requestOf(f.requestId)).toMatchObject({ status: "done", versions_saved: 3 });
    expect(flaky.calls.filter((c) => c.provider === "openai")).toHaveLength(5);
  });
});

describe("ai-jobs handler: page pictures (SS-237)", () => {
  /** The same family, asking for a picture of the page's words instead. The page keeps its drawing unless `drawing` is false. */
  async function pictureRequest(opts: Parameters<typeof familyWithRequest>[0] & { drawing?: boolean; text?: string } = {}) {
    const f = await familyWithRequest(opts);
    if (opts.drawing === false) await exec("UPDATE page SET drawing_asset_id = NULL WHERE id = ?", f.page);
    await exec("UPDATE page SET text = ? WHERE id = ?", opts.text ?? "Pip the synthetic dragon finds a lamp.", f.page);
    await exec("UPDATE magic_polish_request SET feature = 'page_picture', style = 'storybook', source_asset_id = ? WHERE id = ?", opts.drawing === false ? null : f.drawing, f.requestId);
    return f;
  }
  const run = (requestId: string, gateway: ReturnType<typeof fakeGateway>, ctx = jobCtx(env()), using = flags) => createAiJobHandler({ fetch: gateway.fetch, flags: async () => using })(message(requestId), ctx);
  const sentToOpenAi = (gateway: ReturnType<typeof fakeGateway>) => gateway.calls.filter((c) => c.provider === "openai");

  it("allowed: makes 2 pictures from the page's words, moderated, logged for the child and never chosen", async () => {
    const f = await pictureRequest({ drawing: false });
    const gateway = fakeGateway();
    const ctx = jobCtx(env());
    await run(f.requestId, gateway, ctx);
    expect(await requestOf(f.requestId)).toMatchObject({ status: "done", attempts: 1, versions_saved: 2 });
    const versions = await versionsOf(f.page);
    expect(versions).toHaveLength(2);
    for (const v of versions) expect(v).toMatchObject({ source_asset_id: null, chosen_at: null, moderation_status: "passed", created_by_child_profile_id: f.kid });
    const [first] = sentToOpenAi(gateway);
    const body = JSON.parse(String(first?.body)) as { prompt: string };
    expect(body.prompt).toContain("Pip the synthetic dragon finds a lamp.");
    // Nothing about the family goes with the words.
    for (const secret of [f.fam, f.kid, f.book, "Kid MP", "Synthetic Parent"]) expect(String(first?.body)).not.toContain(secret);
    expect(await rows("SELECT DISTINCT feature, child_profile_id AS child FROM ai_use_log WHERE page_id = ?", f.page)).toEqual([{ feature: "page_picture", child: f.kid }]);
    // The words stay out of the logs.
    expect(JSON.stringify(ctx.log.entries)).not.toContain("Pip");
  });

  it("never sends the author's own drawing, and leaves it on the page", async () => {
    const f = await pictureRequest();
    const gateway = fakeGateway();
    await run(f.requestId, gateway);
    for (const call of sentToOpenAi(gateway)) expect(call.body).not.toBeInstanceOf(FormData);
    expect((await rows<{ d: string }>("SELECT drawing_asset_id AS d FROM page WHERE id = ?", f.page))[0]?.d).toBe(f.drawing);
  });

  it("sends the picture another page of the book shows, so the characters match", async () => {
    const f = await pictureRequest({ drawing: false });
    await run(f.requestId, fakeGateway());
    const [version] = await versionsOf(f.page);
    await exec("UPDATE ai_version SET chosen_at = ? WHERE id = ?", Date.now(), version?.id);
    const next = `${f.page}-next`;
    const requestId = uuid(900 + n);
    const now = Date.now();
    await exec("INSERT INTO page (id, book_id, position, layout, text, writer_contributor_id, created_at, updated_at) SELECT ?, book_id, 1, layout, 'Pip sleeps.', illustrator_contributor_id, ?, ? FROM page WHERE id = ?", next, now, now, f.page);
    await exec(
      "INSERT INTO magic_polish_request (id, family_id, book_id, page_id, feature, requested_by_child_profile_id, style, status, attempts, versions_saved, created_at, updated_at) VALUES (?, ?, ?, ?, 'page_picture', ?, 'storybook', 'queued', 0, 0, ?, ?)",
      requestId,
      f.fam,
      f.book,
      next,
      f.kid,
      now,
      now,
    );
    await nextMinute();
    const gateway = fakeGateway();
    await run(requestId, gateway);
    const [call] = sentToOpenAi(gateway);
    const image = (call?.body as FormData).get("image") as File;
    expect(new Uint8Array(await image.arrayBuffer())).toEqual(polished);
    expect(await requestOf(requestId)).toMatchObject({ status: "done", versions_saved: 2 });
  });

  it("denied: below Full, its own flag off, no ai_features consent, or production: no call is made", async () => {
    const light = await pictureRequest({ aiLevel: "light" });
    const off = await pictureRequest();
    const noConsent = await pictureRequest({ aiFeatures: false });
    const production = await pictureRequest();
    const gateway = fakeGateway();
    await run(light.requestId, gateway);
    await run(off.requestId, gateway, jobCtx(env()), await flagsWith(allFlags.filter((flag) => flag !== "ai-page-picture")));
    await run(noConsent.requestId, gateway);
    await run(production.requestId, gateway, jobCtx(env({ APP_ENV: "production", AI_GATEWAY_ID: "storybook-studio-production" })));
    expect(sentToOpenAi(gateway)).toHaveLength(0);
    for (const f of [light, off, noConsent, production]) {
      expect((await requestOf(f.requestId))?.status).toBe("failed");
      expect(await versionsOf(f.page)).toHaveLength(0);
    }
  });

  it("words that don't go to a vendor end the request without a call or a retry", async () => {
    const f = await pictureRequest({ text: "Call me on 555-010-4477 or mail kid@example.test" });
    const gateway = fakeGateway();
    const ctx = jobCtx(env());
    await run(f.requestId, gateway, ctx);
    expect(gateway.calls).toHaveLength(0);
    expect((await requestOf(f.requestId))?.status).toBe("failed");
    expect(JSON.stringify(ctx.log.entries)).toContain("stood_down");
    expect(JSON.stringify(ctx.log.entries)).not.toContain("555");
  });

  it("one shown picture is enough; none is retried", async () => {
    const one = await pictureRequest({ drawing: false });
    let calls = 0;
    await run(one.requestId, fakeGateway({ openai: () => ((calls += 1) === 1 ? editAnswer(polished) : new Response("down", { status: 503 })) }));
    expect(await requestOf(one.requestId)).toMatchObject({ status: "done", versions_saved: 1 });
    const none = await pictureRequest({ drawing: false });
    await expect(run(none.requestId, fakeGateway({ openai: () => new Response("down", { status: 503 }) }))).rejects.toBeInstanceOf(MagicPolishRetryError);
  });
});
