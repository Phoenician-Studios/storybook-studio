import { maxDictationBytes } from "@storybook-studio/ai";
import { AccessDeniedError, InvalidInputError, authorizeDictation, consumeDictationQuota, recordDictation } from "@storybook-studio/db/access";
import type { Actor } from "@storybook-studio/policy";
import { currentChild, currentParent } from "@/lib/auth";
import { getBindings } from "@/lib/bindings";
import { errorName, serverLog } from "@/lib/log";
import { speechToTextFor } from "@/lib/voice/server";
import { voiceTypingContentType, type VoiceTypingResult } from "@/lib/voice/types";

// Voice typing (SS-72; docs/voice-typing.md): POST one short WAV clip of the
// child (or a grown-up scribing for them) saying a page's words; the answer
// is the words, which the editor shows for the child to add to the page. The
// words are saved later like typed words (`saveTextAction`), never here.
//
// On the server, in order, before any audio is read:
//   1. same origin only, and the WAV content type;
//   2. the actor from the verified session (the kid-mode child first, else
//      the parent), never the request;
//   3. `authorizeDictation` (`page.dictate`: may write the page, VPC and the
//      family's `voice_input` toggle);
//   4. voice typing on for the book's family (`voice-to-text` flag and a
//      signed speech vendor). Today it is off everywhere.
// Then the clip (at most 60 seconds) is read into memory, sent to the
// vendor's real-time recognition and dropped, if the clip fits voice
// typing's own rate limit (`consumeDictationQuota`). Every clip the vendor
// heard is logged (`recordDictation`, the per-book AI-use log), words or
// not; if that can't be written, the answer is withheld.
//
// Nothing is stored: no R2 write, no D1 row with audio or words, no log of
// either. Logs carry reason codes and error class names only.

export const dynamic = "force-dynamic";

interface Params {
  readonly params: Promise<{ readonly pageId: string }>;
}

const pageIdPattern = /^[A-Za-z0-9_-]{1,64}$/;

function answer(body: VoiceTypingResult, status = 200): Response {
  return Response.json(body, { status, headers: { "cache-control": "no-store" } });
}

const unavailable = (status = 503) => answer({ ok: false, reason: "unavailable" }, status);

async function sessionActor(): Promise<Actor | null> {
  return (await currentChild()) ?? (await currentParent());
}

/** Read the body up to `limit` bytes; null when it is longer. Kept in memory only. */
async function readCapped(request: Request, limit: number): Promise<Uint8Array<ArrayBuffer> | null> {
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(declared) && declared > limit) return null;
  if (request.body === null) return new Uint8Array(0);
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > limit) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let at = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, at);
    at += chunk.byteLength;
  }
  return bytes;
}

export async function POST(request: Request, { params }: Params): Promise<Response> {
  if (request.headers.get("origin") !== new URL(request.url).origin) return new Response("Forbidden", { status: 403 });
  const type = (request.headers.get("content-type") ?? "").split(";")[0]?.trim().toLowerCase();
  if (type !== voiceTypingContentType) return answer({ ok: false, reason: "try_again" }, 415);
  const { pageId } = await params;
  if (!pageIdPattern.test(pageId)) return unavailable(404);
  const actor = await sessionActor();
  if (!actor) return answer({ ok: false, reason: "signed_out" }, 401);
  const { db } = await getBindings();
  const ctx = { db, actor };

  try {
    const scope = await authorizeDictation(ctx, pageId);
    const speech = await speechToTextFor();
    if (!(await speech.enabledFor(scope.familyId))) return unavailable();

    const clip = await readCapped(request, maxDictationBytes);
    if (clip === null) return answer({ ok: false, reason: "try_again" }, 413);
    // Voice typing's own rate limit, per family and child, before anything is sent (code-review, PR #92).
    if (!(await consumeDictationQuota(ctx, pageId)).allowed) {
      serverLog.log("warn", "voice_to_text.rate_limited", {});
      return answer({ ok: false, reason: "try_again" }, 429);
    }
    const heard = await speech.transcribe(clip, scope.familyId);
    if (heard.outcome === "rejected") return answer({ ok: false, reason: "try_again" }, 422);
    if (heard.outcome === "unavailable") return unavailable();

    // Every clip the vendor heard is logged, words or not (code-review, PR #92): the
    // child's voice reached it either way. A refused log withholds the answer.
    await recordDictation(ctx, { pageId, provider: heard.provider, model: heard.model, occurredAt: new Date() });
    if (heard.outcome === "no_speech") return answer({ ok: false, reason: "no_speech" });
    serverLog.log("info", "voice_to_text.transcribed", {});
    return answer({ ok: true, text: heard.text });
  } catch (error) {
    if (error instanceof AccessDeniedError) {
      serverLog.log("warn", "voice_to_text.refused", { reason: error.reason });
      return unavailable(403);
    }
    if (error instanceof InvalidInputError) {
      serverLog.log("warn", "voice_to_text.failed", { error: errorName(error) });
      return unavailable();
    }
    serverLog.log("error", "voice_to_text.failed", { error: errorName(error) });
    return unavailable();
  }
}
