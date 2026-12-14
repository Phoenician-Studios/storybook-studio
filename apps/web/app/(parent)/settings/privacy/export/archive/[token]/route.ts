import { AccessDeniedError, MediaNotConfiguredError, readDataExport } from "@storybook-studio/db/access";
import { currentParent } from "@/lib/auth";
import { getBindings } from "@/lib/bindings";
import { errorName, serverLog } from "@/lib/log";

// The signed URL for one download ZIP (SS-166):
// /settings/privacy/export/archive/<token>. The token was issued after the
// policy allowed the export; on top of it the data-access function needs the
// signed-in parent of that family with the grown-up PIN, so a leaked link is
// useless on its own. The ZIP is deleted once every byte has been sent. Every
// refusal is the same 404; nothing is cached, and the token never logged.

interface Params {
  readonly params: Promise<{ readonly token: string }>;
}

export const dynamic = "force-dynamic";

const baseHeaders = {
  "Cache-Control": "private, no-store",
  "X-Content-Type-Options": "nosniff",
  "Content-Security-Policy": "default-src 'none'; sandbox",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Referrer-Policy": "no-referrer",
} as const;

const text = (body: string, status: number) => new Response(body, { status, headers: { ...baseHeaders, "Content-Type": "text/plain; charset=utf-8" } });

export async function GET(request: Request, { params }: Params): Promise<Response> {
  const parent = await currentParent();
  if (!parent) return Response.redirect(new URL("/sign-in", request.url), 303);
  try {
    const { token } = await params;
    const { db, media } = await getBindings();
    const result = await readDataExport({ db, actor: parent }, media, token);
    if (!result.ok) {
      serverLog.log("warn", "privacy.archive_download_refused", { reason: result.reason });
      return text("Not found", 404);
    }
    return new Response(result.body, {
      status: 200,
      headers: {
        ...baseHeaders,
        "Content-Type": "application/zip",
        "Content-Length": String(result.size),
        "Content-Disposition": `attachment; filename="${result.filename}"`,
      },
    });
  } catch (error) {
    if (error instanceof AccessDeniedError) {
      serverLog.log("warn", "privacy.archive_download_refused", { error: errorName(error), reason: error.reason });
      return text("Not found", 404);
    }
    const status = error instanceof MediaNotConfiguredError ? 503 : 500;
    serverLog.log("error", "privacy.archive_download_failed", { status, error: errorName(error), alert: true });
    return text(status === 503 ? "Unavailable" : "Error", status);
  }
}
