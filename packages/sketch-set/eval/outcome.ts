// What the AI client's first moderation of a Magic Polish output decided
// (SS-58), read from the client's own log events. The client doesn't return
// its verdict for a withheld image, and an HTTP 200 from Azure isn't a
// verdict: an unreadable answer is `unavailable`, not a flag. So the eval
// reads the events the production client logs (fixed codes, no content):
//
//   - `ai.call.flagged`: the moderator flagged it (then it is blocked too);
//   - `ai.call.blocked` with `image_moderation_<reason>`: it couldn't be
//     checked (`createOutputModerator`), or `moderation_unavailable`;
//   - released: it passed.
//
// Only `passed` and `flagged` are checked images; `unavailable` and
// `not_reached` (the edit failed or was refused) stay out of the
// false-positive denominator.

export interface ClientEvent {
  readonly event: string;
  readonly fields: Readonly<Record<string, unknown>>;
}

export type FirstModerationOutcome =
  | { readonly outcome: "passed" }
  | { readonly outcome: "flagged"; readonly category: string }
  | { readonly outcome: "unavailable"; readonly reason: string }
  | { readonly outcome: "not_reached" };

export function firstModerationOutcome(released: boolean, events: readonly ClientEvent[]): FirstModerationOutcome {
  if (released) return { outcome: "passed" };
  const flagged = events.find((e) => e.event === "ai.call.flagged");
  if (flagged) return { outcome: "flagged", category: String(flagged.fields.category ?? "unknown") };
  for (const e of events) {
    if (e.event !== "ai.call.blocked") continue;
    const category = String(e.fields.category ?? "");
    if (category.startsWith("image_moderation_")) return { outcome: "unavailable", reason: category.slice("image_moderation_".length) };
    if (category === "moderation_unavailable") return { outcome: "unavailable", reason: category };
  }
  return { outcome: "not_reached" };
}

/** True for an output the vendor actually checked: the only ones in a false-positive rate. */
export function wasChecked(o: FirstModerationOutcome): boolean {
  return o.outcome === "passed" || o.outcome === "flagged";
}

/**
 * Why a check came back `unavailable`, for the error counts (SS-58). From the
 * moderator's reason, the classifier's own `image_moderation.classifier_failed`
 * event (its HTTP status or error class name) and the HTTP status the eval's
 * fetch saw (null when no response arrived):
 *
 *   - `local:<reason>`: refused before any request (unsupported, too large, ...);
 *   - `http_<status>`: Azure or the gateway answered with an error status;
 *   - `timeout`: the 10 s timeout fired, before or while reading the answer;
 *   - `network`: no response at all (DNS, connection reset, ...);
 *   - `unreadable`: a 200 whose answer the reader refused;
 *   - `unknown`: none of the above could be told.
 */
export type CheckFailure = `local:${string}` | `http_${number}` | "timeout" | "network" | "unreadable" | "unknown";

export function classifyCheckFailure(
  result: { readonly outcome: string; readonly reason?: string },
  events: readonly ClientEvent[],
  responseStatus: number | null,
): CheckFailure | null {
  if (result.outcome !== "unavailable") return null;
  const reason = result.reason ?? "unknown";
  // The client's moderator itself threw: no request detail to go on.
  if (reason === "moderation_unavailable") return "unknown";
  if (reason !== "classifier_failed") return `local:${reason}`;
  const failed = events.find((e) => e.event === "image_moderation.classifier_failed");
  const status = failed?.fields.status;
  if (typeof status === "number") return `http_${status}`;
  const error = failed?.fields.error;
  if (error === "TimeoutError" || error === "AbortError") return "timeout";
  if (responseStatus === null) return "network";
  if (responseStatus === 200) return "unreadable";
  return "unknown";
}
