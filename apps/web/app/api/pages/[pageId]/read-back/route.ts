import { AiOutputBlockedError, AiProviderError, AiRefusedError, AiUseLogError, readPageAloud } from "@storybook-studio/ai";
import { AccessDeniedError, InvalidInputError, getAiLevelForPage, listPages } from "@storybook-studio/db/access";
import type { Actor } from "@storybook-studio/policy";
import { aiClientFor } from "@/lib/ai/server";
import { currentChild, currentParent } from "@/lib/auth";
import { getBindings } from "@/lib/bindings";
import { errorName, serverLog } from "@/lib/log";
import { readBackAudioType, type ReadBackFailure } from "@/lib/readBack/types";

// Read-back, "Hear my page" (SS-78; docs/word-helper-read-back.md): POST with
// no body; the answer is the page's own saved words read aloud by a computer
// voice, as MP3 audio the editor plays once.
//
// The request carries nothing but the page in the path: no text. The words
// are the page's saved words, read on the server, so the voice can only ever
// read the child's own page. On the server, in order:
//   1. same origin only;
//   2. the actor from the verified session (the kid-mode child first, else
//      the parent), never the request;
//   3. `getAiLevelForPage` (`aiAccess.read`: VPC, the family's ai_features
//      consent, may change the page) gives the AI level and where the call
//      lands. Off stops here;
//   4. the page's saved words, read as the book (`book.read`);
//   5. `readPageAloud` with the request's AI client (`aiClientFor`): the
//      client checks the level again (Light or Full), the `ai-helpers` and
//      `ai-read-aloud` flags, a signed speech vendor and the quota, sends
//      our fixed SSML around those words to the vendor's real-time
//      synthesis through AI Gateway, checks the words it spoke, and logs the
//      call in the book's AI-use log. Today no speech vendor is signed, so
//      every call is refused before anything leaves the Worker.
//
// Nothing is stored: the audio goes from the vendor's answer to this
// response in memory, with `no-store`. No R2 write, no D1 row with words or
// sound, no log of either. Logs carry reason codes and error class names.

export const dynamic = "force-dynamic";

interface Params {
  readonly params: Promise<{ readonly pageId: string }>;
}

const pageIdPattern = /^[A-Za-z0-9_-]{1,64}$/;

function refuse(body: ReadBackFailure, status: number): Response {
  return Response.json(body, { status, headers: { "cache-control": "no-store" } });
}

const unavailable = (status = 503) => refuse({ ok: false, reason: "unavailable" }, status);

async function sessionActor(): Promise<Actor | null> {
  return (await currentChild()) ?? (await currentParent());
}

export async function POST(request: Request, { params }: Params): Promise<Response> {
  if (request.headers.get("origin") !== new URL(request.url).origin) return new Response("Forbidden", { status: 403 });
  const { pageId } = await params;
  if (!pageIdPattern.test(pageId)) return unavailable(404);
  const actor = await sessionActor();
  if (!actor) return refuse({ ok: false, reason: "signed_out" }, 401);
  const { db } = await getBindings();
  const ctx = { db, actor };

  try {
    const { aiLevel, scope } = await getAiLevelForPage(ctx, { pageId });
    if (aiLevel !== "light" && aiLevel !== "full") return unavailable(403);
    const page = (await listPages(ctx, scope.bookId)).find((p) => p.id === pageId);
    if (!page) return unavailable(404);
    const client = await aiClientFor(actor);
    const result = await readPageAloud(client, { context: { ...scope, pageId }, childText: page.text }, { logger: serverLog });
    if (result.kind === "needs_words") return refuse({ ok: false, reason: "needs_words" }, 409);
    if (result.kind === "stood_down") return unavailable();
    serverLog.log("info", "read_back.played", {});
    return new Response(new Uint8Array(result.bytes), {
      status: 200,
      headers: { "content-type": readBackAudioType, "cache-control": "no-store", "x-content-type-options": "nosniff" },
    });
  } catch (error) {
    if (error instanceof AiRefusedError) {
      serverLog.log("warn", "read_back.refused", { reason: error.reason });
      return unavailable(error.reason === "rate_limited" ? 429 : 503);
    }
    if (error instanceof AccessDeniedError) {
      serverLog.log("warn", "read_back.refused", { reason: error.reason });
      return unavailable(403);
    }
    if (error instanceof InvalidInputError || error instanceof AiOutputBlockedError || error instanceof AiProviderError || error instanceof AiUseLogError) {
      serverLog.log("warn", "read_back.failed", { error: errorName(error) });
      return unavailable();
    }
    serverLog.log("error", "read_back.failed", { error: errorName(error) });
    return unavailable();
  }
}
