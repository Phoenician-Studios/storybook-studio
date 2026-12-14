import { MediaNotConfiguredError, readSignedMedia, writeSignedMedia, type MediaRefusal } from "@storybook-studio/db/access";
import { getBindings } from "@/lib/bindings";
import { errorName, serverLog } from "@/lib/log";

// Signed media URLs (SS-32): /media/<token>. The token was issued by a
// data-access function after the policy allowed the read or upload; it names
// one object and one operation and expires in minutes. This handler only
// passes the token and the request body to @storybook-studio/db/access and
// maps the result to a response. It sets no cookies and never says why a
// token was refused.

interface Params {
  readonly params: Promise<{ readonly token: string }>;
}

/** Headers on every media response. */
const baseHeaders = {
  // The token in the URL is the credential: never cache it in shared caches.
  "Cache-Control": "private, no-store",
  "X-Content-Type-Options": "nosniff",
  // Even an object with a surprising type can't run script or load anything.
  "Content-Security-Policy": "default-src 'none'; sandbox",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Referrer-Policy": "no-referrer",
} as const;

const refusalText: Record<MediaRefusal["status"], string> = {
  404: "Not found",
  413: "Too large",
  415: "Unsupported media type",
};

function refuse(status: MediaRefusal["status"]): Response {
  return new Response(refusalText[status], { status, headers: { ...baseHeaders, "Content-Type": "text/plain; charset=utf-8" } });
}

function failure(error: unknown): Response {
  const status = error instanceof MediaNotConfiguredError ? 503 : 500;
  // Never the token or the error message: the class name and status only (SS-35).
  serverLog.log("error", "media.failed", { status, error: errorName(error), alert: true });
  return new Response(status === 503 ? "Unavailable" : "Error", {
    status,
    headers: { ...baseHeaders, "Content-Type": "text/plain; charset=utf-8" },
  });
}

function contentLengthOf(request: Request): number | null {
  const header = request.headers.get("content-length");
  if (header === null || !/^\d+$/.test(header)) return null;
  return Number(header);
}

export async function GET(_request: Request, { params }: Params): Promise<Response> {
  try {
    const { token } = await params;
    const { db, media } = await getBindings();
    const result = await readSignedMedia(db, media, token);
    if (!result.ok) return refuse(result.status);
    return new Response(result.body, {
      status: 200,
      headers: { ...baseHeaders, "Content-Type": result.contentType, "Content-Length": String(result.size) },
    });
  } catch (error) {
    return failure(error);
  }
}

export async function PUT(request: Request, { params }: Params): Promise<Response> {
  try {
    const { token } = await params;
    const { db, media } = await getBindings();
    const result = await writeSignedMedia(db, media, token, {
      contentType: request.headers.get("content-type"),
      contentLength: contentLengthOf(request),
      body: request.body,
    });
    if (!result.ok) return refuse(result.status);
    return new Response(null, { status: 204, headers: baseHeaders });
  } catch (error) {
    return failure(error);
  }
}
