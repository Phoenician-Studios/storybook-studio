// Typed errors the AI client throws. Boundaries (route handlers, server
// actions, queue consumers) map them to a safe, generic response: never the
// reason, the provider's message or any internal ID (CLAUDE.md).

/** Why the client refused to make a call. Fixed codes, safe to log. */
export const aiRefusalReasons = [
  "not_configured",
  "invalid_request",
  "provider_not_enabled",
  "access_denied",
  "ai_level_too_low",
  "rate_limited",
] as const;
export type AiRefusalReason = (typeof aiRefusalReasons)[number];

/** The call was refused before anything left the Worker. */
export class AiRefusedError extends Error {
  override readonly name = "AiRefusedError";
  constructor(readonly reason: AiRefusalReason) {
    super(`AI call refused: ${reason}`);
  }
}

/** The provider answered, but moderation (or a moderation failure) held the output back. */
export class AiOutputBlockedError extends Error {
  override readonly name = "AiOutputBlockedError";
  constructor(readonly category: string) {
    super(`AI output blocked: ${category}`);
  }
}

/** The gateway or provider failed (network, timeout, non-2xx, unreadable output). */
export class AiProviderError extends Error {
  override readonly name = "AiProviderError";
  constructor(readonly status: number | null) {
    super(status === null ? "AI provider call failed" : `AI provider returned ${status}`);
  }
}

/** The output was fine, but the per-book AI-use log couldn't be written, so it is withheld. */
export class AiUseLogError extends Error {
  override readonly name = "AiUseLogError";
  constructor() {
    super("AI use could not be logged; output withheld");
  }
}
