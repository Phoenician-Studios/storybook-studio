// A page left open across a deploy (SS-227). The server refuses an action the
// new build doesn't know (409), and every later save from that page fails the
// same way, so "try again" is the wrong advice: the page needs a reload.
// Code that catches a server action's error passes it here, and
// OutdatedPageNotice says so once, on every screen.

let outdated = false;
const listeners = new Set<() => void>();

/** Next throws this when the server doesn't have the action. Matched by name: its own check is still `unstable_`. */
function isUnrecognizedAction(error: unknown): boolean {
  return error instanceof Error && error.name === "UnrecognizedActionError";
}

/** Look at an error from a server action. Anything but an outdated page is ignored. */
export function noteActionError(error: unknown): void {
  if (outdated || !isUnrecognizedAction(error)) return;
  outdated = true;
  for (const listener of listeners) listener();
}

export function isPageOutdated(): boolean {
  return outdated;
}

export function onPageOutdated(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Tests share the module: start each one with a current page. */
export function resetOutdatedPage(): void {
  outdated = false;
  for (const listener of listeners) listener();
}
