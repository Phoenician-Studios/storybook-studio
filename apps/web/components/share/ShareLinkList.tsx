import type { ShareLinkView } from "@storybook-studio/db/access";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { TextLink } from "@/components/ui/TextLink";
import { revokeShareLinkAction } from "@/lib/share/actions";
import { shareDate } from "@/lib/share/types";
import { ShareLinkViews, ShareLinkViewsNote } from "./ShareLinkViews";

/** A link and its book. The book's title is shown only on a list of several books. */
export type ListedShareLink = ShareLinkView & { readonly bookId: string; readonly bookTitle?: string };

// Share links that haven't run out (SS-103), each with how often and when it
// was opened (SS-105) and "Turn off". Turning one off needs no PIN: a parent
// can always stop sharing at once. The link itself isn't here, because we
// don't keep it. Used for one book, and for the whole family on the dashboard.
export function ShareLinkList({ title, links }: { readonly title: string; readonly links: readonly ListedShareLink[] }) {
  return (
    <Card aria-labelledby="links-h" gap={4}>
      <h2 id="links-h" className="text-[22px] font-semibold">
        {title}
      </h2>
      {links.length === 0 ? (
        <p className="leading-relaxed text-ink-muted">No links right now.</p>
      ) : (
        <>
          <ul className="flex flex-col gap-3">
            {links.map((link) => (
              <li key={link.id} className="flex flex-wrap items-start justify-between gap-3 border-t border-line pt-3">
                <div className="flex min-w-0 flex-col gap-1">
                  {link.bookTitle === undefined ? null : (
                    <TextLink href={`/books/${encodeURIComponent(link.bookId)}/share`} className="self-start">
                      {link.bookTitle || "Untitled book"}
                    </TextLink>
                  )}
                  <span className="font-strong">Made on {shareDate(link.createdAt)}</span>
                  <span className="text-sm text-ink-muted">
                    {link.working ? `Works until ${shareDate(link.expiresAt)}` : "Not working: the book has changed or isn’t ready to share. Make a new link once it is."}
                  </span>
                  <ShareLinkViews views={link.views} automatedViews={link.automatedViews} recentViews={link.recentViews} />
                </div>
                <form action={revokeShareLinkAction}>
                  <input type="hidden" name="bookId" value={link.bookId} />
                  <input type="hidden" name="linkId" value={link.id} />
                  <Button
                    type="submit"
                    variant="danger"
                    aria-label={`Turn off the link${link.bookTitle === undefined ? "" : ` to ${link.bookTitle || "Untitled book"}`} made on ${shareDate(link.createdAt)}`}
                  >
                    Turn off
                  </Button>
                </form>
              </li>
            ))}
          </ul>
          <ShareLinkViewsNote />
        </>
      )}
    </Card>
  );
}
