import { AccessDeniedError, MediaNotConfiguredError, readBookPdf } from "@storybook-studio/db/access";
import { releasePictureOptions } from "@/lib/moderation/server";
import { currentParent } from "@/lib/auth";
import { getBindings } from "@/lib/bindings";
import { errorName, serverLog } from "@/lib/log";

// The signed URL for a book's PDF (SS-104): /books/<bookId>/pdf/<token>. The
// token is a 5-minute capability for one PDF, issued after the policy allowed
// `book.downloadPdf`; on top of it the data-access function needs the
// family's signed-in parent with the grown-up PIN, so a leaked link is
// useless on its own, and a child (kid mode has no parent actor) gets
// nothing. It re-checks that the book is still approved and unchanged. Every
// refusal is the same 404; nothing is cached, and the token is never logged.

interface Params {
  readonly params: Promise<{ readonly bookId: string; readonly token: string }>;
}

export const dynamic = "force-dynamic";

const baseHeaders = {
  "Cache-Control": "private, no-store",
  "X-Content-Type-Options": "nosniff",
  "Content-Security-Policy": "default-src 'none'; sandbox",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Referrer-Policy": "no-referrer",
} as const;

const text = (body: string, status: number) =>
  new Response(body, {
    status,
    headers: { ...baseHeaders, "Content-Type": "text/plain; charset=utf-8" },
  });

export async function GET(request: Request, { params }: Params): Promise<Response> {
  const parent = await currentParent();
  if (!parent) return Response.redirect(new URL("/sign-in", request.url), 303);
  try {
    const { bookId, token } = await params;
    const { db, media } = await getBindings();
    const ctx = { db, actor: parent };
    const result = await readBookPdf(ctx, media, bookId, token, await releasePictureOptions(ctx, parent.familyId, bookId));
    if (!result.ok) {
      serverLog.log("warn", "book_pdf.download_refused", {
        reason: result.reason,
      });
      return text("Not found", 404);
    }
    return new Response(result.body, {
      status: 200,
      headers: {
        ...baseHeaders,
        "Content-Type": "application/pdf",
        "Content-Length": String(result.size),
        "Content-Disposition": `attachment; filename="${result.filename}"`,
      },
    });
  } catch (error) {
    if (error instanceof AccessDeniedError) {
      serverLog.log("warn", "book_pdf.download_refused", {
        error: errorName(error),
        reason: error.reason,
      });
      return text("Not found", 404);
    }
    const status = error instanceof MediaNotConfiguredError ? 503 : 500;
    serverLog.log("error", "book_pdf.download_failed", {
      status,
      error: errorName(error),
      alert: true,
    });
    return text(status === 503 ? "Unavailable" : "Error", status);
  }
}
