import type { ToastTone } from "@/lib/toast";
import { ShowOnce } from "./ShowOnce";

/**
 * The toast for a server action that came back with its outcome in the
 * address, such as `?saved=1` (SS-241). It shows once: a reload, the
 * back button or the page refreshing itself doesn't say it again. `topic` is
 * the name in the address.
 * Without JavaScript the message is on the page instead.
 */
export function FlashToast({ topic, message, tone = "success" }: { readonly topic: string; readonly message: string; readonly tone?: ToastTone }) {
  return (
    <>
      <noscript>
        <p className="rounded-card border-card border-line bg-white p-4 font-strong text-ink">{message}</p>
      </noscript>
      {/* A new answer from the server is a new toast, even with the same words. */}
      <ShowOnce answer={crypto.randomUUID()} topic={topic} message={message} tone={tone} />
    </>
  );
}
