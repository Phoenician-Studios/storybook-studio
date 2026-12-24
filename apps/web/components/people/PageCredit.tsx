import type { PageCreditsView } from "@storybook-studio/db/access";
import { Button } from "@/components/ui/Button";
import { textLinkClass } from "@/components/ui/TextLink";
import { reassignPageCreditAction } from "@/lib/books/contributorActions";
import { PersonAvatar, type Maker } from "./PersonAvatar";
import { RoleMark } from "./roles";

export type CreditPart = "writer" | "illustrator";

const partNames = { writer: "Words by", illustrator: "Pictures by" } as const;

interface Props {
  readonly bookId: string;
  readonly page: Pick<PageCreditsView, "pageId" | "position">;
  /** Who is credited with each part, or null for no one yet. */
  readonly credited: Readonly<Record<CreditPart, Maker | null>>;
  /** Who can be given each part. */
  readonly takers: Readonly<Record<CreditPart, readonly Maker[]>>;
}

/** Who made one page, and giving a part of it to someone else (SS-88, SS-231). */
export function PageCredit({ bookId, page, credited, takers }: Props) {
  const number = page.position + 1;
  return (
    <li className="flex gap-4 rounded-card border-card border-line bg-white p-4 shadow-sm sm:p-5">
      <span aria-hidden="true" className="relative grid h-16 w-13 flex-none place-items-center rounded-l-sm rounded-r-lg bg-marigold-soft font-display text-[26px] shadow-sm before:absolute before:inset-y-0 before:left-0 before:w-1.5 before:rounded-l-sm before:bg-marigold">
        {number}
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-3">
        <h3 className="sr-only">Page {number}</h3>
        {(["writer", "illustrator"] as const).map((part) => {
          const maker = credited[part];
          return (
            <div key={part} className="flex flex-wrap items-center justify-between gap-x-4">
              <p className="flex min-h-control items-center gap-2.5">
                {maker ? (
                  <span className="flex-none">
                    <PersonAvatar maker={maker} size={36} />
                  </span>
                ) : (
                  <span className="grid h-9 w-9 flex-none place-items-center rounded-full border-2 border-dashed border-sand text-ink-muted">
                    <RoleMark role={part} size={18} />
                  </span>
                )}
                <span className="min-w-0 wrap-anywhere">
                  {partNames[part]} <strong className="font-strong">{maker?.name ?? "No one yet"}</strong>
                </span>
              </p>
              {takers[part].length > 0 ? (
                <details className="pl-11.5 open:w-full sm:pl-0 sm:open:pl-11.5">
                  <summary className={`flex min-h-control w-fit cursor-pointer items-center ${textLinkClass}`}>
                    {maker ? "Give to someone else" : "Choose who"}<span className="sr-only">: {part === "writer" ? "words" : "pictures"} on page {number}</span>
                  </summary>
                  <form action={reassignPageCreditAction} className="flex flex-wrap items-center gap-3 pb-2">
                    <input type="hidden" name="bookId" value={bookId} />
                    <input type="hidden" name="pageId" value={page.pageId} />
                    <input type="hidden" name="part" value={part} />
                    <select
                      name="person"
                      defaultValue={maker?.key ?? ""}
                      aria-label={`${partNames[part]} on page ${number}`}
                      className="min-h-control max-w-full rounded-field border-card border-field bg-white px-3 text-ink focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-focus"
                    >
                      {maker ? null : <option value="">Choose someone</option>}
                      {takers[part].map((taker) => (
                        <option key={taker.key} value={taker.key}>
                          {taker.name}
                        </option>
                      ))}
                    </select>
                    <Button type="submit" variant="secondary">
                      Save<span className="sr-only"> {part === "writer" ? "words" : "pictures"} on page {number}</span>
                    </Button>
                  </form>
                </details>
              ) : null}
            </div>
          );
        })}
      </div>
    </li>
  );
}
