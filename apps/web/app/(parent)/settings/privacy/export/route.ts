import { AccessDeniedError, exportChildData } from "@storybook-studio/db/access";
import { currentParent } from "@/lib/auth";
import { getBindings } from "@/lib/bindings";
import { errorName, serverLog } from "@/lib/log";

// "Download everything" on the privacy dashboard (SS-66): a JSON file with
// each child's profile, the words of their pages and the list of their
// files. The actor and family come from the verified session; the policy
// needs the grown-up PIN (`childData.export`) and allows it without VPC, so
// it works during the 30 days after a withdrawal. The data-access function
// writes the audit row. Nothing is cached, and nothing about the child is
// logged.

// Per request: it depends on the session.
export const dynamic = "force-dynamic";

function back(to: string, request: Request): Response {
  return Response.redirect(new URL(to, request.url), 303);
}

export async function GET(request: Request): Promise<Response> {
  const parent = await currentParent();
  if (!parent) return back("/sign-in", request);
  const { db } = await getBindings();
  try {
    const data = await exportChildData({ db, actor: parent }, parent.familyId);
    const day = data.exportedAt.slice(0, 10);
    return new Response(JSON.stringify(data, null, 2), {
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Content-Disposition": `attachment; filename="storybook-studio-children-${day}.json"`,
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (error) {
    if (error instanceof AccessDeniedError) {
      serverLog.log("warn", "privacy.export_refused", { error: errorName(error), reason: error.reason });
      return back(error.reason === "grown_up_pin_required" ? "/settings/privacy?error=pin" : "/settings/privacy?error=failed", request);
    }
    throw error;
  }
}
