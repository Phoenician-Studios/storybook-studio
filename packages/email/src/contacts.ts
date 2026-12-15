import { z } from "zod";
import type { EmailConfig } from "./config";
import { EmailContactError } from "./errors";
import { plunkApiBase } from "./plunk";
import type { FetchLike } from "./types";

// Deleting a parent's contact at Plunk (SS-180). Every `POST /v1/send`
// creates or updates a contact for the recipient, and Plunk keeps it until
// we delete it, with the email records (recipient, subject, sender, time,
// delivery events) on it indefinitely. Deleting the contact deletes those
// too: in Plunk's AGPL source (branch `next`, packages/db/prisma/schema.prisma)
// `Email.contact` and `Event.contact` are `onDelete: Cascade`, and
// `ContactService.delete` deletes the contact row. See docs/email.md.
//
// Plunk has no lookup by exact address, so: `GET /contacts?search=<address>`
// (a case-insensitive substring match), keep the exact matches, then
// `DELETE /contacts/:id` for each (204; 404 means it's already gone). Both
// need the key's `contacts: write` permission (write includes read).
//
// Idempotent: an address with no contact (never sent to, or already
// deleted) is "not_found", which callers treat as done. One attempt per call,
// with a timeout; failures throw EmailContactError (status and code only,
// never the address) and the caller retries on its next run. Never logs.

const defaultTimeoutMs = 10_000;
/** Pages of search results to read for one address. A substring search for a full address matches very few contacts. */
const maxPages = 10;

const contactList = z.object({
  data: z.array(z.object({ id: z.string().min(1).max(200), email: z.string() })),
  cursor: z.string().nullish(),
  hasMore: z.boolean().optional(),
});
const failure = z.object({ error: z.object({ code: z.string().regex(/^[A-Z][A-Z0-9_]{0,63}$/) }) });

export interface PlunkContactsOptions {
  readonly fetch?: FetchLike;
  readonly timeoutMs?: number;
}

/** What deleting an address's contact did. Both mean the provider holds nothing for it now. */
export type ContactDeletion = "deleted" | "not_found";

/** Deletes the provider's contact (and its email and event records) for one address. */
export interface EmailContactDeleter {
  readonly provider: "plunk";
  /** Throws EmailContactError if the provider couldn't be asked or refused. */
  deleteContact(address: string): Promise<ContactDeletion>;
}

async function readJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return undefined;
  }
}

async function errorFor(response: Response): Promise<EmailContactError> {
  const parsed = failure.safeParse(await readJson(response));
  const retryable = response.status === 429 || response.status >= 500;
  return new EmailContactError(response.status, parsed.success ? parsed.data.error.code : "HTTP_ERROR", retryable);
}

/** The contact deleter for this environment's Plunk project. */
export function createPlunkContacts(config: EmailConfig, options: PlunkContactsOptions = {}): EmailContactDeleter {
  const doFetch: FetchLike = options.fetch ?? ((input, init) => fetch(input, init));
  const timeoutMs = options.timeoutMs ?? defaultTimeoutMs;
  const headers = { Authorization: `Bearer ${config.secretKey}`, Accept: "application/json" };

  async function call(url: string, method: "GET" | "DELETE"): Promise<Response> {
    try {
      return await doFetch(url, { method, headers, signal: AbortSignal.timeout(timeoutMs) });
    } catch {
      throw new EmailContactError(0, "NETWORK_ERROR", true);
    }
  }

  async function findIds(address: string): Promise<string[]> {
    const wanted = address.trim().toLowerCase();
    const ids: string[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < maxPages; page++) {
      const query = new URLSearchParams({ search: wanted, limit: "100" });
      if (cursor !== undefined) query.set("cursor", cursor);
      const response = await call(`${plunkApiBase}/contacts?${query.toString()}`, "GET");
      if (!response.ok) throw await errorFor(response);
      const list = contactList.safeParse(await readJson(response));
      if (!list.success) throw new EmailContactError(response.status, "UNEXPECTED_RESPONSE", true);
      for (const contact of list.data.data) if (contact.email.trim().toLowerCase() === wanted) ids.push(contact.id);
      if (list.data.hasMore !== true || !list.data.cursor) return ids;
      cursor = list.data.cursor;
    }
    // More pages than any real search for one address: refuse rather than miss a contact.
    throw new EmailContactError(200, "TOO_MANY_MATCHES", false);
  }

  return {
    provider: "plunk",
    async deleteContact(address) {
      const ids = await findIds(address);
      let deleted = false;
      for (const id of ids) {
        const response = await call(`${plunkApiBase}/contacts/${encodeURIComponent(id)}`, "DELETE");
        if (response.status === 404) continue;
        if (!response.ok) throw await errorFor(response);
        deleted = true;
      }
      return deleted ? "deleted" : "not_found";
    },
  };
}
