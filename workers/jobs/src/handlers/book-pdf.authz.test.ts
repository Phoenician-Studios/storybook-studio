import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PDFDocument } from "pdf-lib";
import { getPlatformProxy } from "wrangler";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { bookPdfJob, jobSchemas } from "../messages";
import type { Env, MediaR2Binding } from "../runtime";
import { memoryLogger } from "../../test/helpers";
import { createFakeRenderer } from "../../test/print-fakes";
import { BookPdfRendererUnavailableError } from "./book-pdf";
import { createPrintRenderHandler } from "./print-render";

// Authorization test for the parent's screen PDF job (SS-104), on a local D1
// and R2 from this Worker's wrangler.jsonc (Miniflare, in memory) and the fake
// PDF renderer: Browser Rendering is never called in tests. The job acts as
// the `print` system actor through the print-render handler. Allowed: a
// queued PDF of an approved book is rendered at the trimmed page size and
// stored under export/. Denied: a family that withdrew consent. Blocked on
// the server: a book that changed after the parent asked. Synthetic data only.

const here = path.dirname(fileURLToPath(import.meta.url));
const workerRoot = path.resolve(here, "..", "..");
const migrationsDir = path.resolve(workerRoot, "..", "..", "packages", "db", "migrations");

interface D1Like {
  prepare(sql: string): {
    bind(...values: unknown[]): {
      run(): Promise<unknown>;
      all(): Promise<{ results: unknown[] }>;
    };
    run(): Promise<unknown>;
  };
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
    BOOK_ROOM: {
      idFromName: () => {
        throw new Error("unused");
      },
      get: () => {
        throw new Error("unused");
      },
    },
    DB: db,
    BACKUPS: { put: unused, list: unused, delete: unused },
    MEDIA: media,
  };
}

async function exec(sql: string, ...values: unknown[]) {
  await db
    .prepare(sql)
    .bind(...values)
    .run();
}

async function rows<T>(sql: string, ...values: unknown[]): Promise<T[]> {
  return (
    await db
      .prepare(sql)
      .bind(...values)
      .all()
  ).results as T[];
}

const message = (bookPdfId: string) =>
  bookPdfJob.parse({
    v: 1,
    jobId: crypto.randomUUID(),
    enqueuedAt: "2026-12-17T00:00:00.000Z",
    kind: "print-render.book-pdf",
    bookPdfId,
  });

/** A family with VPC, a child, an approved two-page book (one drawing), and a queued PDF for it. */
async function familyWithPdf(tag: string, n: number, opts: { credited?: boolean } = {}) {
  const fam = `fam-bp${tag}`;
  const now = Date.now();
  await exec("INSERT INTO family (id, legal_hold, created_at, updated_at) VALUES (?, 0, ?, ?)", fam, now, now);
  await exec(
    "INSERT INTO parent_user (id, family_id, role, name, email, email_verified, created_at, updated_at) VALUES (?, ?, 'owner', 'Synthetic Parent', ?, 1, ?, ?)",
    `parent-bp${tag}`,
    fam,
    `parent-bp${tag}@example.test`,
    now,
    now,
  );
  await exec(
    "INSERT INTO consent_record (id, family_id, parent_user_id, purpose, action, method, notice_version, recorded_at) VALUES (?, ?, ?, 'vpc', 'granted', 'card_check', 'test-1', ?)",
    crypto.randomUUID(),
    fam,
    `parent-bp${tag}`,
    now - 1000,
  );
  await exec(
    "INSERT INTO child_profile (id, family_id, nickname, age_band, avatar, pin_hash, ai_level, created_at, updated_at) VALUES (?, ?, 'Kid BP', '5-8', 'avatar-fox', 'hash:synthetic', 'off', 0, 0)",
    `kid-bp${tag}`,
    fam,
  );
  const book = `book-bp${tag}`;
  await exec(
    "INSERT INTO book (id, family_id, title, mode, status, last_edited_at, created_at, updated_at) VALUES (?, ?, 'Synthetic PDF book', 'kid', 'draft', ?, ?, ?)",
    book,
    fam,
    now,
    now,
    now,
  );
  await exec("INSERT INTO contributor (id, book_id, child_profile_id, role, created_at) VALUES (?, ?, ?, 'writer', ?)", `contrib-bp${tag}`, book, `kid-bp${tag}`, now);
  const key = `media/00000000-0000-4000-b000-${String(n).padStart(12, "0")}`;
  await media.put(key, png.buffer, {
    httpMetadata: { contentType: "image/png" },
    onlyIf: { etagDoesNotMatch: "*" },
  });
  await exec(
    "INSERT INTO asset (id, family_id, book_id, kind, status, r2_key, content_type, created_at) VALUES (?, ?, ?, 'drawing', 'ready', ?, 'image/png', ?)",
    `drawing-bp${tag}`,
    fam,
    book,
    key,
    now,
  );
  const writer = opts.credited === false ? null : `contrib-bp${tag}`;
  await exec(
    "INSERT INTO page (id, book_id, position, layout, text, drawing_asset_id, writer_contributor_id, created_at, updated_at) VALUES (?, ?, 0, 'picture_top', 'Synthetic page one', ?, ?, ?, ?)",
    `page-bp${tag}-1`,
    book,
    `drawing-bp${tag}`,
    writer,
    now,
    now,
  );
  await exec(
    "INSERT INTO page (id, book_id, position, layout, text, writer_contributor_id, created_at, updated_at) VALUES (?, ?, 1, 'spread', '', ?, ?, ?)",
    `page-bp${tag}-2`,
    book,
    writer,
    now,
    now,
  );
  await exec("UPDATE book SET status = 'approved' WHERE id = ?", book);
  const [b] = await rows<{ content_revision: number }>("SELECT content_revision FROM book WHERE id = ?", book);
  const bookPdfId = crypto.randomUUID();
  await exec(
    "INSERT INTO book_pdf (id, family_id, book_id, content_revision, status, created_at, expires_at) VALUES (?, ?, ?, ?, 'queued', ?, ?)",
    bookPdfId,
    fam,
    book,
    b?.content_revision ?? 0,
    now,
    now + 3600_000,
  );
  return { fam, book, bookPdfId, parent: `parent-bp${tag}` };
}

const pdfRow = async (id: string) =>
  (
    await rows<{
      status: string;
      r2_key: string | null;
      byte_size: number | null;
    }>("SELECT status, r2_key, byte_size FROM book_pdf WHERE id = ?", id)
  )[0];

beforeAll(async () => {
  const proxy = await getPlatformProxy<{ DB: D1Like; MEDIA: MediaR2Binding }>({
    configPath: path.join(workerRoot, "wrangler.jsonc"),
    persist: false,
  });
  db = proxy.env.DB;
  media = proxy.env.MEDIA;
  dispose = () => proxy.dispose();
  for (const file of readdirSync(migrationsDir)
    .filter((f) => f.endsWith(".sql"))
    .sort()) {
    for (const statement of readFileSync(path.join(migrationsDir, file), "utf8").split("--> statement-breakpoint")) {
      if (statement.trim()) await db.prepare(statement).run();
    }
  }
}, 60_000);

afterAll(async () => {
  await dispose();
});

let n = 0;
let fam: Awaited<ReturnType<typeof familyWithPdf>>;
beforeEach(async () => {
  n++;
  fam = await familyWithPdf(String(n), n);
});

describe("book-pdf job (SS-104)", () => {
  it("rides the print-render queue: its message validates there, IDs only", () => {
    const body = {
      v: 1,
      jobId: crypto.randomUUID(),
      enqueuedAt: "2026-12-17T00:00:00.000Z",
      kind: "print-render.book-pdf",
      bookPdfId: crypto.randomUUID(),
    };
    expect(jobSchemas["print-render"].safeParse(body).success).toBe(true);
    expect(jobSchemas["print-render"].safeParse({ ...body, title: "Synthetic" }).success).toBe(false);
  });

  it("allowed: renders the queued PDF of an approved book at the trimmed page size, covers first and last, and stores it under export/", async () => {
    const renderer = createFakeRenderer();
    const log = memoryLogger();
    await createPrintRenderHandler(() => renderer)(message(fam.bookPdfId), {
      env: env(),
      log,
      attempt: 1,
    });

    expect(renderer.calls).toHaveLength(1);
    const [doc] = renderer.calls[0] ?? [];
    expect(doc?.widthIn).toBe(8.5);
    expect(doc?.heightIn).toBe(8.5);
    const kinds = [...(doc?.html ?? "").matchAll(/data-kind="([a-z-]+)"/g)].map((m) => m[1]);
    expect(kinds[0]).toBe("cover-front");
    expect(kinds.at(-1)).toBe("cover-back");
    expect(kinds).not.toContain("blank");
    expect(kinds).toContain("keepsake");

    const row = await pdfRow(fam.bookPdfId);
    expect(row?.status).toBe("ready");
    expect(row?.r2_key).toMatch(/^export\//);
    const object = await media.get(row!.r2_key!);
    const pdf = await PDFDocument.load(new Uint8Array(await new Response(object!.body).arrayBuffer()));
    expect(pdf.getPageCount()).toBe(kinds.length);
    expect(pdf.getPage(0).getMediaBox().width).toBeCloseTo(8.5 * 72, 3);

    expect(log.entries.find((e) => e.event === "book_pdf.completed")).toMatchObject({ level: "info", fields: { bookPdfId: fam.bookPdfId } });
    const logged = JSON.stringify(log.entries);
    expect(logged).not.toContain("Synthetic page one");
    expect(logged).not.toContain("Kid BP");
  });

  it("a repeat delivery after the render does nothing", async () => {
    const renderer = createFakeRenderer();
    await createPrintRenderHandler(() => renderer)(message(fam.bookPdfId), {
      env: env(),
      log: memoryLogger(),
      attempt: 1,
    });
    const log = memoryLogger();
    await createPrintRenderHandler(() => renderer)(message(fam.bookPdfId), {
      env: env(),
      log,
      attempt: 2,
    });
    expect(renderer.calls).toHaveLength(1);
    expect(log.entries.find((e) => e.event === "book_pdf.already_rendered")).toBeDefined();
  });

  it("blocked: the book changed after the parent asked (back to review); nothing rendered", async () => {
    await exec("UPDATE page SET text = 'Synthetic page one, changed' WHERE id = ?", `page-bp${n}-1`);
    const renderer = createFakeRenderer();
    const log = memoryLogger();
    await createPrintRenderHandler(() => renderer)(message(fam.bookPdfId), {
      env: env(),
      log,
      attempt: 1,
    });
    expect(renderer.calls).toHaveLength(0);
    expect(log.entries.find((e) => e.event === "book_pdf.blocked")).toMatchObject({ level: "warn", fields: { reason: "unavailable" } });
    expect((await pdfRow(fam.bookPdfId))?.status).toBe("queued");
  });

  it("denied: a family that withdrew consent; acked and alerted, nothing rendered", async () => {
    await exec(
      "INSERT INTO consent_record (id, family_id, parent_user_id, purpose, action, notice_version, recorded_at) VALUES (?, ?, ?, 'vpc', 'revoked', 'test-1', ?)",
      crypto.randomUUID(),
      fam.fam,
      fam.parent,
      Date.now(),
    );
    const renderer = createFakeRenderer();
    const log = memoryLogger();
    await createPrintRenderHandler(() => renderer)(message(fam.bookPdfId), {
      env: env(),
      log,
      attempt: 1,
    });
    expect(renderer.calls).toHaveLength(0);
    expect(log.entries.find((e) => e.event === "book_pdf.denied")).toMatchObject({
      level: "error",
      fields: { reason: "consent_required", alert: true },
    });
  });

  it("cross-family: another family's queued PDF still renders", async () => {
    const other = await familyWithPdf(`x${n}`, 900 + n);
    const renderer = createFakeRenderer();
    await createPrintRenderHandler(() => renderer)(message(other.bookPdfId), {
      env: env(),
      log: memoryLogger(),
      attempt: 1,
    });
    expect((await pdfRow(other.bookPdfId))?.status).toBe("ready");
    expect((await pdfRow(fam.bookPdfId))?.status).toBe("queued");
  });

  it("fails (and alerts) when the words don't fit or a picture didn't decode; the parent can ask again", async () => {
    const renderer = createFakeRenderer({ overflowingBoxes: 1 });
    const log = memoryLogger();
    await createPrintRenderHandler(() => renderer)(message(fam.bookPdfId), {
      env: env(),
      log,
      attempt: 1,
    });
    expect((await pdfRow(fam.bookPdfId))?.status).toBe("failed");
    expect(log.entries.find((e) => e.event === "book_pdf.failed")).toMatchObject({
      level: "error",
      fields: { failures: "text_overflow", alert: true },
    });
  });

  it("fails a book with no credited author (it can't be laid out)", async () => {
    const other = await familyWithPdf(`u${n}`, 950 + n, { credited: false });
    const log = memoryLogger();
    await createPrintRenderHandler(() => createFakeRenderer())(message(other.bookPdfId), { env: env(), log, attempt: 1 });
    expect((await pdfRow(other.bookPdfId))?.status).toBe("failed");
    expect(log.entries.find((e) => e.event === "book_pdf.failed")?.fields).toMatchObject({ failures: "layout_authors" });
  });

  it("throws (so the message retries) without a renderer", async () => {
    await expect(
      createPrintRenderHandler(() => null)(message(fam.bookPdfId), {
        env: env(),
        log: memoryLogger(),
        attempt: 1,
      }),
    ).rejects.toBeInstanceOf(BookPdfRendererUnavailableError);
    expect((await pdfRow(fam.bookPdfId))?.status).toBe("queued");
  });
});
