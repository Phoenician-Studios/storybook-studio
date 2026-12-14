import { AccessDeniedError, ArchiveInterruptedError, ArchiveRateLimitedError, ArchiveTooLargeError, createChildDataArchive } from "@storybook-studio/db/access";
import { currentParent } from "@/lib/auth";
import { getBindings } from "@/lib/bindings";
import { errorName, serverLog } from "@/lib/log";

// "Download everything" with the drawings and recordings (SS-166). The
// privacy dashboard's form posts here; the data-access function checks the
// policy (own family, grown-up PIN), builds the ZIP in R2 and returns a
// signed URL for one download, which this sends the browser to (303). A
// plain form post, not a server action, so the browser downloads the file
// itself. Same-origin only. The actor and family come from the verified
// session, never the form. Logs counts and error class names only.

// Per request: it depends on the session.
export const dynamic = "force-dynamic";

function back(to: string, request: Request): Response {
  return Response.redirect(new URL(to, request.url), 303);
}

const failed = (request: Request, code: string) => back(`/settings/privacy?exportError=${code}#download`, request);

export async function POST(request: Request): Promise<Response> {
  // A cross-site form can't make a ZIP (the session cookie is SameSite too).
  if (request.headers.get("origin") !== new URL(request.url).origin) return new Response("Forbidden", { status: 403 });
  const parent = await currentParent();
  if (!parent) return back("/sign-in", request);
  const { db, media } = await getBindings();
  try {
    const archive = await createChildDataArchive({ db, actor: parent }, media, parent.familyId);
    serverLog.log("info", "privacy.archive_created", { files: archive.files, bytes: archive.byteSize });
    return back(archive.url, request);
  } catch (error) {
    if (error instanceof AccessDeniedError) {
      serverLog.log("warn", "privacy.archive_refused", { error: errorName(error), reason: error.reason });
      return failed(request, error.reason === "grown_up_pin_required" ? "pin" : "failed");
    }
    if (error instanceof ArchiveTooLargeError) return failed(request, "too_large");
    if (error instanceof ArchiveRateLimitedError) return failed(request, "rate_limited");
    // The family's data was deleted, or a newer ZIP made, at the same moment: nothing was kept.
    if (error instanceof ArchiveInterruptedError) return failed(request, "failed");
    serverLog.log("error", "privacy.archive_failed", { error: errorName(error), alert: true });
    return failed(request, "failed");
  }
}
