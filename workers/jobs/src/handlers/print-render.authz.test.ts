import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PDFDocument } from "pdf-lib";
import { getPlatformProxy } from "wrangler";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { printRenderJob } from "../messages";
import type { Env, MediaR2Binding } from "../runtime";
import { memoryLogger } from "../../test/helpers";
import { createFakeRenderer } from "../../test/print-fakes";
import { createPrintRenderHandler, handlePrintRender, PrintRendererUnavailableError, printActor, rendererFor } from "./print-render";

// Authorization test for the print renderer (SS-97), on a local D1 and R2
// from this Worker's wrangler.jsonc (Miniflare, in memory) and a fake PDF
// renderer: Browser Rendering is never called in tests. The job acts as the
// `print` system actor. Allowed: an approved book is rendered, preflighted
// and stored. Denied: a family that withdrew consent (cross-family: another
// family's job still renders). Blocked on the server, inside the consumer:
// fan-art and moderation flags, review and legal holds, unapproved books.
// Synthetic data only.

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

function env(): Env {
  const unused = () => Promise.reject(new Error("unused"));
  return {
    APP_ENV: "local",
    RETENTION_QUEUE: { send: () => Promise.resolve() },
    BOOK_ROOM: { idFromName: () => { throw new Error("unused"); }, get: () => { throw new Error("unused"); } },
    DB: db,
    BACKUPS: { put: unused, list: unused, delete: unused },
    MEDIA: media,
  };
}

async function exec(sql: string, ...values: unknown[]) {
  await db.prepare(sql).bind(...values).run();
}

async function rows<T>(sql: string, ...values: unknown[]): Promise<T[]> {
  return (await db.prepare(sql).bind(...values).all()).results as T[];
}

const jobId = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const message = (printJobId: string) =>
  printRenderJob.parse({ v: 1, jobId: crypto.randomUUID(), enqueuedAt: "2026-12-14T00:00:00.000Z", kind: "print-render.render", printJobId });

/** A family with VPC, a child, an approved two-page book (one drawing), and a queued print job for it. */
async function familyWithOrder(tag: string, n: number) {
  const fam = `fam-pr${tag}`;
  const now = Date.now();
  await exec("INSERT INTO family (id, legal_hold, created_at, updated_at) VALUES (?, 0, ?, ?)", fam, now, now);
  await exec(
    "INSERT INTO parent_user (id, family_id, role, name, email, email_verified, created_at, updated_at) VALUES (?, ?, 'owner', 'Synthetic Parent', ?, 1, ?, ?)",
    `parent-pr${tag}`,
    fam,
    `parent-pr${tag}@example.test`,
    now,
    now,
  );
  await exec(
    "INSERT INTO consent_record (id, family_id, parent_user_id, purpose, action, method, notice_version, recorded_at) VALUES (?, ?, ?, 'vpc', 'granted', 'card_check', 'test-1', ?)",
    crypto.randomUUID(),
    fam,
    `parent-pr${tag}`,
    now - 1000,
  );
  await exec(
    "INSERT INTO child_profile (id, family_id, nickname, age_band, avatar, pin_hash, ai_level, created_at, updated_at) VALUES (?, ?, 'Kid PR', '5-8', 'avatar-fox', 'hash:synthetic', 'off', 0, 0)",
    `kid-pr${tag}`,
    fam,
  );
  const book = `book-pr${tag}`;
  await exec("INSERT INTO book (id, family_id, title, mode, status, last_edited_at, created_at, updated_at) VALUES (?, ?, 'Synthetic print book', 'kid', 'approved', ?, ?, ?)", book, fam, now, now, now);
  await exec("INSERT INTO contributor (id, book_id, child_profile_id, role, created_at) VALUES (?, ?, ?, 'writer', ?)", `contrib-pr${tag}`, book, `kid-pr${tag}`, now);
  const key = `media/00000000-0000-4000-a000-${String(n).padStart(12, "0")}`;
  await media.put(key, png.buffer, { httpMetadata: { contentType: "image/png" }, onlyIf: { etagDoesNotMatch: "*" } });
  await exec(
    "INSERT INTO asset (id, family_id, book_id, kind, status, r2_key, content_type, created_at) VALUES (?, ?, ?, 'drawing', 'ready', ?, 'image/png', ?)",
    `drawing-pr${tag}`,
    fam,
    book,
    key,
    now,
  );
  await exec(
    "INSERT INTO page (id, book_id, position, layout, text, drawing_asset_id, writer_contributor_id, created_at, updated_at) VALUES (?, ?, 0, 'picture_top', 'Synthetic page one', ?, ?, ?, ?)",
    `page-pr${tag}-1`,
    book,
    `drawing-pr${tag}`,
    `contrib-pr${tag}`,
    now,
    now,
  );
  await exec(
    "INSERT INTO page (id, book_id, position, layout, text, writer_contributor_id, created_at, updated_at) VALUES (?, ?, 1, 'spread', '', ?, ?, ?)",
    `page-pr${tag}-2`,
    book,
    `contrib-pr${tag}`,
    now,
    now,
  );
  // Approved once the pages are in: any change to them sends a book back to review (SS-96).
  await exec("UPDATE book SET status = 'approved' WHERE id = ?", book);
  await exec("INSERT INTO orders (id, family_id, placed_by_parent_user_id, status, created_at, updated_at) VALUES (?, ?, ?, 'paid', ?, ?)", `order-pr${tag}`, fam, `parent-pr${tag}`, now, now);
  await exec(
    "INSERT INTO order_item (id, order_id, book_id, product, quantity, unit_price_cents, created_at) VALUES (?, ?, ?, 'softcover_8x8', 1, 2000, ?)",
    `item-pr${tag}`,
    `order-pr${tag}`,
    book,
    now,
  );
  const printJobId = jobId(n);
  await exec("INSERT INTO print_job (id, order_item_id, vendor, status, created_at, updated_at) VALUES (?, ?, 'interim', 'queued', ?, ?)", printJobId, `item-pr${tag}`, now, now);
  return { fam, book, printJobId, parent: `parent-pr${tag}` };
}

const statusOf = async (printJobId: string) => (await rows<{ status: string }>("SELECT status FROM print_job WHERE id = ?", printJobId))[0]?.status;
const printFilesOf = (book: string) => rows<{ id: string; r2_key: string; status: string }>("SELECT id, r2_key, status FROM asset WHERE book_id = ? AND kind = 'print_pdf'", book);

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

let n = 0;
/** Deterministic job numbers for the extra families a test makes (no random IDs: SS-175). */
let extra = 1000;
const nextNumber = () => ++extra;
let fam: Awaited<ReturnType<typeof familyWithOrder>>;
beforeEach(async () => {
  n++;
  fam = await familyWithOrder(String(n), n);
});

describe("print-render handler (SS-97)", () => {
  it("acts as the print job, never another system job", () => {
    expect(printActor).toEqual({ kind: "system", job: "print" });
  });

  it("allowed: renders an approved book with the fake renderer, preflights it and stores both PDFs; logs IDs only", async () => {
    const renderer = createFakeRenderer();
    const log = memoryLogger();
    await createPrintRenderHandler(() => renderer)(message(fam.printJobId), { env: env(), log, attempt: 1 });

    // One browser session for both documents.
    expect(renderer.calls).toHaveLength(1);
    expect(renderer.calls[0]).toHaveLength(2);
    expect(await statusOf(fam.printJobId)).toBe("rendered");
    const files = await printFilesOf(fam.book);
    expect(files).toHaveLength(2);
    expect(files.every((f) => f.status === "ready")).toBe(true);

    // The stored interior: 24 pages (a page, a spread, two keepsakes, blanks), trim and bleed boxes stamped.
    const [job] = await rows<{ pdf_asset_id: string }>("SELECT pdf_asset_id FROM print_job WHERE id = ?", fam.printJobId);
    const interior = files.find((f) => f.id === job?.pdf_asset_id);
    const object = await media.get(interior!.r2_key);
    const pdf = await PDFDocument.load(new Uint8Array(await new Response(object!.body).arrayBuffer()));
    expect(pdf.getPageCount()).toBe(24);
    const first = pdf.getPage(0);
    expect(first.getMediaBox().width).toBeCloseTo(8.25 * 72, 3);
    expect(first.getTrimBox()).toMatchObject({ x: 9, y: 9 });
    expect(first.getTrimBox().width).toBeCloseTo(8 * 72, 3);

    expect(log.entries.find((e) => e.event === "print.render.completed")).toMatchObject({ level: "info", fields: { printJobId: fam.printJobId, pages: 24 } });
    const logged = JSON.stringify(log.entries);
    expect(logged).not.toContain("Synthetic page one");
    expect(logged).not.toContain("Kid PR");
    expect(logged).not.toContain(fam.fam);
  });

  it("a repeat delivery after the render does nothing", async () => {
    const renderer = createFakeRenderer();
    await createPrintRenderHandler(() => renderer)(message(fam.printJobId), { env: env(), log: memoryLogger(), attempt: 1 });
    const log = memoryLogger();
    await createPrintRenderHandler(() => renderer)(message(fam.printJobId), { env: env(), log, attempt: 2 });
    expect(renderer.calls).toHaveLength(1);
    expect(await printFilesOf(fam.book)).toHaveLength(2);
    expect(log.entries.map((e) => e.event)).toContain("print.render.already_rendered");
  });

  it("blocked in the consumer: a fan-art flag added after the job was queued stops it before rendering", async () => {
    await exec(
      "INSERT INTO moderation_flag (id, family_id, asset_id, source, category, status, created_at) VALUES (?, ?, ?, 'image_moderation', 'fan_art', 'open', ?)",
      crypto.randomUUID(),
      fam.fam,
      `drawing-pr${n}`,
      Date.now(),
    );
    const renderer = createFakeRenderer();
    const log = memoryLogger();
    await createPrintRenderHandler(() => renderer)(message(fam.printJobId), { env: env(), log, attempt: 1 });
    expect(renderer.calls).toHaveLength(0);
    expect(await statusOf(fam.printJobId)).toBe("queued");
    expect(await printFilesOf(fam.book)).toEqual([]);
    expect(log.entries.find((e) => e.event === "print.render.blocked")).toMatchObject({ level: "warn", fields: { reason: "flagged" } });
  });

  it("blocked in the consumer: a moderation flag on the text, a review hold, a legal hold, an unapproved book", async () => {
    const cases: [string, () => Promise<void>, string][] = [
      ["flagged", () => exec("INSERT INTO moderation_flag (id, family_id, book_id, source, category, status, created_at) VALUES (?, ?, ?, 'user_report', 'violence', 'open', ?)", crypto.randomUUID(), fam.fam, fam.book, Date.now()), "flagged"],
      ["review", () => exec("UPDATE book SET review_hold = 'needs_review' WHERE id = ?", fam.book), "review_hold"],
      ["legal", () => exec("UPDATE family SET legal_hold = 1 WHERE id = ?", fam.fam), "legal_hold"],
      ["draft", () => exec("UPDATE book SET status = 'draft' WHERE id = ?", fam.book), "not_approved"],
    ];
    for (const [, block, reason] of cases) {
      const f = await familyWithOrder(`${n}-${reason}`, nextNumber());
      fam = f;
      await block();
      const renderer = createFakeRenderer();
      const log = memoryLogger();
      await createPrintRenderHandler(() => renderer)(message(f.printJobId), { env: env(), log, attempt: 1 });
      expect(renderer.calls, reason).toHaveLength(0);
      expect(await statusOf(f.printJobId), reason).toBe("queued");
      expect(log.entries.find((e) => e.event === "print.render.blocked"), reason).toMatchObject({ fields: { reason } });
    }
  });

  it("image moderation on for the family (SS-184): an unchecked drawing holds the job and alerts; a passed one prints", async () => {
    const secret = "synthetic-test-secret-that-is-long-enough-0123456789";
    const asked: string[] = [];
    const flagsOn: Env = {
      ...env(),
      FLAG_CONTEXT_SECRET: secret,
      FLAGS: {
        getBooleanValue: async (flag: string) => {
          asked.push(flag);
          return flag === "image-moderation";
        },
      },
    };
    const renderer = createFakeRenderer();
    const log = memoryLogger();
    await createPrintRenderHandler(() => renderer)(message(fam.printJobId), { env: flagsOn, log, attempt: 1 });
    expect(renderer.calls).toHaveLength(0);
    expect(await statusOf(fam.printJobId)).toBe("queued");
    expect(log.entries.find((e) => e.event === "print.render.blocked")).toMatchObject({ level: "error", fields: { reason: "picture_unchecked", alert: true } });
    expect(asked).toContain("image-moderation");

    // The same job prints once its drawing passed moderation, asking the flag again before the store.
    await exec("UPDATE asset SET moderation_status = 'passed' WHERE id = ?", `drawing-pr${n}`);
    asked.length = 0;
    await createPrintRenderHandler(() => renderer)(message(fam.printJobId), { env: flagsOn, log: memoryLogger(), attempt: 2 });
    expect(await statusOf(fam.printJobId)).toBe("rendered");
    expect(asked.filter((f) => f === "image-moderation")).toHaveLength(2);
  });

  it("image moderation off (no FLAGS binding): the unchecked drawing prints, as before SS-184", async () => {
    const renderer = createFakeRenderer();
    await createPrintRenderHandler(() => renderer)(message(fam.printJobId), { env: env(), log: memoryLogger(), attempt: 1 });
    expect(await statusOf(fam.printJobId)).toBe("rendered");
  });

  it("denied (cross-family): a family that withdrew consent isn't rendered; another family's job still is", async () => {
    await exec(
      "INSERT INTO consent_record (id, family_id, parent_user_id, purpose, action, notice_version, recorded_at) VALUES (?, ?, ?, 'vpc', 'revoked', 'test-1', ?)",
      crypto.randomUUID(),
      fam.fam,
      fam.parent,
      Date.now(),
    );
    const other = await familyWithOrder(`${n}-other`, nextNumber());
    const renderer = createFakeRenderer();
    const log = memoryLogger();
    const handler = createPrintRenderHandler(() => renderer);
    await handler(message(fam.printJobId), { env: env(), log, attempt: 1 });
    expect(renderer.calls).toHaveLength(0);
    expect(await statusOf(fam.printJobId)).toBe("queued");
    expect(log.entries.find((e) => e.event === "print.render.denied")).toMatchObject({ level: "error", fields: { reason: "consent_required", alert: true } });

    await handler(message(other.printJobId), { env: env(), log: memoryLogger(), attempt: 1 });
    expect(await statusOf(other.printJobId)).toBe("rendered");
    expect(await printFilesOf(fam.book)).toEqual([]);
  });

  it("preflight: a wrong page size, a missing page or an unembedded font marks the job preflight_failed and alerts; nothing is stored", async () => {
    for (const options of [{ widthErrorIn: 0.25 }, { dropLastPage: true }, { unembeddedFont: true }] as const) {
      const f = await familyWithOrder(`${n}-pf-${Object.keys(options)[0]}`, nextNumber());
      const log = memoryLogger();
      await createPrintRenderHandler(() => createFakeRenderer(options))(message(f.printJobId), { env: env(), log, attempt: 1 });
      expect(await statusOf(f.printJobId)).toBe("preflight_failed");
      expect(await printFilesOf(f.book)).toEqual([]);
      expect(log.entries.find((e) => e.event === "print.preflight_failed")).toMatchObject({ level: "error", fields: { alert: true } });
    }
  });

  // Regression (Codex review on PR #57): overflowing story text was clipped in print without notice.
  it("text that doesn't fit its box fails preflight (text_overflow), alerts and stores nothing", async () => {
    const log = memoryLogger();
    await createPrintRenderHandler(() => createFakeRenderer({ overflowingBoxes: 1 }))(message(fam.printJobId), { env: env(), log, attempt: 1 });
    expect(await statusOf(fam.printJobId)).toBe("preflight_failed");
    expect(await printFilesOf(fam.book)).toEqual([]);
    expect(log.entries.find((e) => e.event === "print.preflight_failed")).toMatchObject({
      level: "error",
      fields: { failures: "interior_text_overflow,cover_text_overflow", alert: true },
    });
  });

  // Regression (Codex review on PR #57): a corrupt or truncated drawing fails to decode in the browser,
  // and the PDF printed with the picture missing. The job now fails instead, for the interior and the cover.
  it("a drawing that doesn't decode fails preflight (interior_image_failed) and stores nothing", async () => {
    const key = `media/00000000-0000-4000-a000-${String(n).padStart(12, "0")}`;
    // Truncated: not even a PNG signature. The fake renderer, like Chromium, can't decode it.
    await media.delete(key);
    await media.put(key, new Uint8Array([0x89, 0x50]).buffer, { httpMetadata: { contentType: "image/png" }, onlyIf: { etagDoesNotMatch: "*" } });
    const log = memoryLogger();
    await createPrintRenderHandler(() => createFakeRenderer())(message(fam.printJobId), { env: env(), log, attempt: 1 });
    expect(await statusOf(fam.printJobId)).toBe("preflight_failed");
    expect(await printFilesOf(fam.book)).toEqual([]);
    expect(log.entries.find((e) => e.event === "print.preflight_failed")).toMatchObject({ level: "error", fields: { failures: "interior_image_failed", alert: true } });
  });

  // SS-95: the print checks run again on what is about to print. A picture too small to print clearly blocks.
  it("a drawing far under 300 DPI fails the print checks (layout_very_low_resolution) and stores nothing", async () => {
    const key = `media/00000000-0000-4000-a000-${String(n).padStart(12, "0")}`;
    // A PNG header for a 100 × 100 px picture: synthetic, no image data.
    const tiny = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 100, 0, 0, 0, 100, 8, 6, 0, 0, 0]);
    await media.delete(key);
    await media.put(key, tiny.buffer, { httpMetadata: { contentType: "image/png" }, onlyIf: { etagDoesNotMatch: "*" } });
    const log = memoryLogger();
    const renderer = createFakeRenderer();
    await createPrintRenderHandler(() => renderer)(message(fam.printJobId), { env: env(), log, attempt: 1 });
    expect(await statusOf(fam.printJobId)).toBe("preflight_failed");
    expect(await printFilesOf(fam.book)).toEqual([]);
    expect(log.entries.find((e) => e.event === "print.preflight_failed")).toMatchObject({ level: "error", fields: { failures: "layout_very_low_resolution", alert: true } });
  });

  it("a cover picture that doesn't decode fails preflight (cover_image_failed)", async () => {
    const coverKey = `media/00000000-0000-4000-c000-${String(n).padStart(12, "0")}`;
    await media.put(coverKey, new Uint8Array([1, 2, 3]).buffer, { httpMetadata: { contentType: "image/png" }, onlyIf: { etagDoesNotMatch: "*" } });
    const now = Date.now();
    await exec(
      "INSERT INTO asset (id, family_id, book_id, kind, status, r2_key, content_type, created_at) VALUES (?, ?, ?, 'cover_image', 'ready', ?, 'image/png', ?)",
      `cover-img-${n}`,
      fam.fam,
      fam.book,
      coverKey,
      now,
    );
    await exec("INSERT INTO cover (id, book_id, title, front_image_asset_id, created_at, updated_at) VALUES (?, ?, 'Synthetic cover', ?, ?, ?)", `cover-${n}`, fam.book, `cover-img-${n}`, now, now);
    // A new cover sends the book back to review (SS-96): approved again as it is now.
    await exec("UPDATE book SET status = 'approved' WHERE id = ?", fam.book);
    const log = memoryLogger();
    await createPrintRenderHandler(() => createFakeRenderer())(message(fam.printJobId), { env: env(), log, attempt: 1 });
    expect(await statusOf(fam.printJobId)).toBe("preflight_failed");
    expect(await printFilesOf(fam.book)).toEqual([]);
    expect(log.entries.find((e) => e.event === "print.preflight_failed")).toMatchObject({ fields: { failures: "cover_image_failed" } });
  });

  it("without the Browser Rendering binding, or when rendering fails, the job throws (retry, then the DLQ alerts) and can render later", async () => {
    expect(rendererFor(env())).toBeNull();
    await expect(handlePrintRender(message(fam.printJobId), { env: env(), log: memoryLogger(), attempt: 1 })).rejects.toBeInstanceOf(PrintRendererUnavailableError);
    await expect(
      createPrintRenderHandler(() => createFakeRenderer({ fail: new Error("synthetic daily limit") }))(message(fam.printJobId), { env: env(), log: memoryLogger(), attempt: 2 }),
    ).rejects.toThrow();
    expect(await printFilesOf(fam.book)).toEqual([]);
    // The retry finds the job still claimable and finishes it.
    await createPrintRenderHandler(() => createFakeRenderer())(message(fam.printJobId), { env: env(), log: memoryLogger(), attempt: 3 });
    expect(await statusOf(fam.printJobId)).toBe("rendered");
  });
});
