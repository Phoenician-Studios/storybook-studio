import { z } from "zod";
import { BackupExportError } from "./errors";

// A client for the D1 export REST API (SS-35):
// POST /accounts/{account_id}/d1/database/{database_id}/export
// The export is polled until it completes; an export that isn't polled is
// cancelled by Cloudflare. While it runs the database is briefly unavailable,
// so the job runs at night. The result is a signed download URL (valid for an
// hour) of a SQL dump in D1's own import format.
//
// The token needs Account → D1 → Edit on this account only. It is the
// D1_EXPORT_API_TOKEN secret of the jobs Worker (docs/backups.md); it is never
// logged, and the signed URL isn't either.

export interface D1Export {
  /** The signed download URL. Never log it. */
  readonly signedUrl: string;
  /** The Time Travel bookmark the dump was taken at. */
  readonly atBookmark: string;
}

export interface D1ExportClient {
  exportDatabase(): Promise<D1Export>;
}

export interface D1ExportClientOptions {
  readonly accountId: string;
  readonly databaseId: string;
  readonly apiToken: string;
  readonly fetch: typeof fetch;
  /** Waits between polls. Tests pass a no-op. */
  readonly sleep?: (ms: number) => Promise<void>;
  readonly pollIntervalMs?: number;
  /** Give up after this many polls (default: 10 minutes at 2 s). */
  readonly maxPolls?: number;
  readonly apiBase?: string;
}

const pollResponse = z.object({
  success: z.boolean(),
  result: z
    .object({
      status: z.string().optional(),
      at_bookmark: z.string().optional(),
      error: z.string().optional(),
      result: z.object({ signed_url: z.string().url(), filename: z.string().optional() }).optional(),
    })
    .optional(),
});

const idPattern = /^[0-9a-f-]{32,36}$/i;

export function createD1ExportClient(options: D1ExportClientOptions): D1ExportClient {
  const { accountId, databaseId, apiToken } = options;
  if (!idPattern.test(accountId) || !idPattern.test(databaseId)) throw new BackupExportError("start");
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const interval = options.pollIntervalMs ?? 2_000;
  const maxPolls = options.maxPolls ?? 300;
  const url = `${options.apiBase ?? "https://api.cloudflare.com/client/v4"}/accounts/${accountId}/d1/database/${databaseId}/export`;

  async function call(body: Record<string, unknown>, stage: "start" | "poll"): Promise<z.infer<typeof pollResponse>> {
    let response: Response;
    try {
      response = await options.fetch(url, {
        method: "POST",
        headers: { Authorization: `Bearer ${apiToken}`, "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
    } catch {
      throw new BackupExportError(stage);
    }
    if (!response.ok) throw new BackupExportError(stage);
    const parsed = pollResponse.safeParse(await response.json().catch(() => null));
    if (!parsed.success || !parsed.data.success) throw new BackupExportError(stage);
    return parsed.data;
  }

  return {
    async exportDatabase() {
      let data = await call({ output_format: "polling" }, "start");
      for (let polls = 0; ; polls++) {
        const result = data.result;
        if (result?.status === "error") throw new BackupExportError("status");
        if (result?.status === "complete") {
          if (!result.result || !result.at_bookmark) throw new BackupExportError("status");
          return { signedUrl: result.result.signed_url, atBookmark: result.at_bookmark };
        }
        if (!result?.at_bookmark) throw new BackupExportError("poll");
        if (polls >= maxPolls) throw new BackupExportError("timeout");
        await sleep(interval);
        data = await call({ output_format: "polling", current_bookmark: result.at_bookmark }, "poll");
      }
    },
  };
}
