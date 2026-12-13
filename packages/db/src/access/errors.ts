import type { DenyReason } from "@storybook-studio/policy";

/**
 * Thrown when the policy denies a request, including when the resource
 * doesn't exist (so IDs can't be probed). Boundaries map it to a 404 or 403
 * with a generic message; `reason` is for logs, never for the client.
 */
export class AccessDeniedError extends Error {
  override readonly name = "AccessDeniedError";
  constructor(readonly reason: DenyReason) {
    super("Access denied");
  }
}

/** Input that a data-access function refuses. Safe to show as "invalid input". */
export class InvalidInputError extends Error {
  override readonly name = "InvalidInputError";
  constructor(readonly field: string) {
    super(`Invalid ${field}`);
  }
}
