// Shared by the share-link server actions and the parent's screen (SS-103).

export type ShareLinkProblem = "pin" | "consent" | "own_work" | "pictures" | "limit" | "unavailable" | "failed";

export type CreateShareLinkState =
  | { readonly kind: "idle" }
  /** The link, shown once: `/share/<secret>`. `expiresOn` is an ISO date. */
  | { readonly kind: "made"; readonly path: string; readonly expiresOn: string }
  | { readonly kind: "problem"; readonly reason: ShareLinkProblem };

/** A day for the parent's screens, the same on the server and in the browser. */
export function shareDate(value: Date): string {
  return value.toLocaleDateString("en-US", { dateStyle: "long", timeZone: "UTC" });
}
