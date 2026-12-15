// The message and transport shapes. Structurally the same as `OutgoingEmail`
// and `EmailSender` in @storybook-studio/db/access (auth/email.ts), so a
// sender from this package plugs straight into parent auth and the retention
// jobs without this package depending on the database layer.

/** One email to a parent. `to` is the parent's own address; nothing about a child goes in it. */
export interface EmailMessage {
  readonly to: string;
  readonly subject: string;
  /** Plain-text version. Plunk derives its own from `html`, so the Plunk adapter doesn't send it. */
  readonly text: string;
  readonly html: string;
}

/** Sends one email. Throws (an `EmailSendError`) if the provider didn't accept it. */
export interface EmailTransport {
  /** Which provider keeps a contact per recipient (SS-180): the address is tracked so its contact can be deleted later. */
  readonly provider?: "plunk";
  send(message: EmailMessage): Promise<void>;
}

/** The `fetch` the adapter calls. Injected, so tests use a fake and never reach the provider. */
export type FetchLike = (input: string, init: RequestInit) => Promise<Response>;
