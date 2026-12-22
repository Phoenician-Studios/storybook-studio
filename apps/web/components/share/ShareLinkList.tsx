import type { ShareLinkView } from "@storybook-studio/db/access";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { revokeShareLinkAction } from "@/lib/share/actions";
import { shareDate } from "@/lib/share/types";

// A book's share links that haven't run out (SS-103), each with "Turn off".
// Turning one off needs no PIN: a parent can always stop sharing at once. The
// link itself isn't here, because we don't keep it.
export function ShareLinkList({ bookId, links }: { readonly bookId: string; readonly links: readonly ShareLinkView[] }) {
  return (
    <Card aria-labelledby="links-h" gap={4}>
      <h2 id="links-h" className="text-[22px] font-semibold">
        Links to this book
      </h2>
      {links.length === 0 ? (
        <p className="leading-relaxed text-ink-muted">No links right now.</p>
      ) : (
        <ul className="flex flex-col gap-3">
          {links.map((link) => (
            <li key={link.id} className="flex flex-wrap items-center justify-between gap-3 border-t border-line pt-3">
              <span className="flex flex-col">
                <span className="font-strong">Made on {shareDate(link.createdAt)}</span>
                <span className="text-sm text-ink-muted">
                  {link.working ? `Works until ${shareDate(link.expiresAt)}` : "Not working: the book has changed or isn’t ready to share. Make a new link once it is."}
                </span>
              </span>
              <form action={revokeShareLinkAction}>
                <input type="hidden" name="bookId" value={bookId} />
                <input type="hidden" name="linkId" value={link.id} />
                <Button type="submit" variant="danger" aria-label={`Turn off the link made on ${shareDate(link.createdAt)}`}>
                  Turn off
                </Button>
              </form>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
