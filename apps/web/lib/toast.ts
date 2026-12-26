// Toasts (SS-241, docs/skins.md): short messages about something that just
// happened, shown over the page by `Toaster` in the layouts. Kept in this tab
// only; nothing here is stored or sent.

export type ToastTone = "success" | "error";

export interface Toast {
  readonly id: number;
  /** A new toast takes the place of an older one with the same topic. */
  readonly topic: string;
  readonly message: string;
  readonly tone: ToastTone;
  /** The page it was shown on. It goes when the person leaves that page. */
  readonly path: string;
}

/** The most on show at once: the oldest goes first. */
export const maxToasts = 3;

const none: readonly Toast[] = [];
let toasts: readonly Toast[] = none;
let lastId = 0;
const listeners = new Set<() => void>();

function set(next: readonly Toast[]) {
  toasts = next;
  for (const listener of listeners) listener();
}

/**
 * Show a toast. Only for something that just happened and needs nothing done
 * about it, or only another try. What a person must fix or read slowly stays
 * on the page.
 */
export function showToast({ message, tone = "success", topic = message }: { message: string; tone?: ToastTone; topic?: string }): void {
  const toast: Toast = { id: ++lastId, topic, message, tone, path: window.location.pathname };
  set([...toasts.filter((t) => t.topic !== topic), toast].slice(-maxToasts));
}

export function dismissToast(id: number): void {
  if (toasts.some((t) => t.id === id)) set(toasts.filter((t) => t.id !== id));
}

/** Take a topic's toast away, for example when the person tries again. */
export function clearToasts(topic: string): void {
  if (toasts.some((t) => t.topic === topic)) set(toasts.filter((t) => t.topic !== topic));
}

/** Drop the toasts of the pages the person has left. */
export function keepToastsOf(path: string): void {
  if (toasts.some((t) => t.path !== path)) set(toasts.filter((t) => t.path === path));
}

/**
 * For work that takes a while: take this before the first `await`, and what
 * it says once the person has left the page is dropped, not shown on the page
 * they went to.
 */
export function toastsForThisPage(): { readonly show: typeof showToast; readonly clear: typeof clearToasts } {
  const path = window.location.pathname;
  const still = () => window.location.pathname === path;
  return {
    show: (toast) => {
      if (still()) showToast(toast);
    },
    clear: (topic) => {
      if (still()) clearToasts(topic);
    },
  };
}

export function onToasts(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export const currentToasts = (): readonly Toast[] => toasts;
export const noToasts = (): readonly Toast[] => none;

/** How long a success toast stays: longer for more words. */
export function toastDurationMs(message: string): number {
  return Math.max(6_000, 3_000 + message.length * 80);
}
