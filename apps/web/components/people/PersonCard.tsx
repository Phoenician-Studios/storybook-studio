import type { ContributorRole } from "@storybook-studio/db/access";
import { Button } from "@/components/ui/Button";
import { setContributorRolesAction } from "@/lib/books/contributorActions";
import { PersonAvatar, type Maker } from "./PersonAvatar";
import { PickTile } from "./PickTile";
import { RoleMark, roleInfo } from "./roles";

const roles = ["writer", "illustrator", "editor"] as const satisfies readonly ContributorRole[];
const grounds = ["bg-cover-sky", "bg-cover-rose", "bg-marigold-soft", "bg-teal-soft"] as const;

interface Props {
  readonly bookId: string;
  readonly maker: Maker;
  readonly current: readonly ContributorRole[];
  /** Their place in the family's list, for the colour of the card. */
  readonly index: number;
}

/** One family member and what they do on the book (SS-87, SS-231). */
export function PersonCard({ bookId, maker, current, index }: Props) {
  return (
    <li className="flex flex-col rounded-card border-card border-line bg-white shadow-sm">
      <div className={`flex items-center gap-4 rounded-t-card px-5 py-4 ${grounds[index % grounds.length]}`}>
        <span className="flex-none rounded-full bg-white p-1 shadow-sm">
          <PersonAvatar maker={maker} size={68} />
        </span>
        <div className="min-w-0">
          <h3 className="font-display text-[26px] leading-tight wrap-anywhere">{maker.name}</h3>
          <p>{current.length > 0 ? "On this book" : "Not on this book yet"}</p>
        </div>
      </div>
      <form action={setContributorRolesAction} aria-label={maker.name} className="flex flex-1 flex-col gap-5 p-5">
        <input type="hidden" name="bookId" value={bookId} />
        <input type="hidden" name="personKind" value={maker.kind} />
        <input type="hidden" name="personId" value={maker.id} />
        <fieldset className="flex-1">
          <legend className="sr-only">What {maker.name} can do</legend>
          <div className="grid grid-cols-3 gap-3">
            {roles.map((role) => (
              <PickTile key={role} type="checkbox" name="role" value={role} defaultChecked={current.includes(role)} className="flex-col items-center gap-2 px-1.5 py-4 text-center">
                <span className="grid h-12 w-12 place-items-center rounded-full bg-paper text-teal group-has-checked:bg-teal group-has-checked:text-white">
                  <RoleMark role={role} />
                </span>
                <span className="text-sm leading-snug font-strong sm:text-base sm:leading-snug">{roleInfo[role].name}</span>
              </PickTile>
            ))}
          </div>
        </fieldset>
        <Button type="submit" variant="secondary" className="max-w-full self-start wrap-anywhere">
          Save for {maker.name}
        </Button>
      </form>
    </li>
  );
}
