// Typed errors. Their messages and fields never hold an address, a subject,
// a body or the API key, so callers may log `name`, `status` and `code`.

/** The provider didn't accept the email (or couldn't be reached). */
export class EmailSendError extends Error {
  override readonly name = "EmailSendError";

  constructor(
    /** HTTP status, or 0 when the request never got an answer (network error, timeout). */
    readonly status: number,
    /** The provider's machine-readable error code when it sent one (for example `RATE_LIMIT_EXCEEDED`), else a local code. */
    readonly code: string,
    /** True for errors a later attempt may get past: no answer, 429 or 5xx. */
    readonly retryable: boolean,
  ) {
    super(`Email not accepted (status ${status}, ${code})`);
  }
}

/** The provider couldn't delete a contact (or couldn't be reached), SS-180. */
export class EmailContactError extends Error {
  override readonly name = "EmailContactError";

  constructor(
    /** HTTP status, or 0 when the request never got an answer (network error, timeout). */
    readonly status: number,
    /** The provider's machine-readable error code when it sent one, else a local code. */
    readonly code: string,
    /** True for errors a later attempt may get past: no answer, 429 or 5xx. */
    readonly retryable: boolean,
  ) {
    super(`Email contact not deleted (status ${status}, ${code})`);
  }
}

/** The email settings are set but invalid, or only half set. Fix the environment's secrets. */
export class EmailConfigError extends Error {
  override readonly name = "EmailConfigError";

  constructor(
    /** Which setting is wrong. Never its value. */
    readonly setting: "PLUNK_SECRET_KEY" | "EMAIL_FROM",
    readonly problem: "missing" | "invalid",
  ) {
    super(`Email setting ${setting} is ${problem}`);
  }
}
