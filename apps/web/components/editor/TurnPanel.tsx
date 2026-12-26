import type { TurnCandidate, TurnTask, TurnView } from "@storybook-studio/db/access";
import { FlashToast } from "@/components/toast/FlashToast";
import { passTurnAction } from "@/lib/books/turnActions";
import { HearItButton } from "./HearItButton";

// "Your turn" on a book (SS-89, the Collab board): a big banner when it's the
// signed-in person's turn, a quiet line when it's someone else's, and the
// "Pass the turn" form for anyone working on the book. Turn alerts go only
// to grown-ups' accounts (the data layer sends them); a child sees their turn
// only here, inside the app.

const focus = "focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-ink";

const taskWords: Record<TurnTask, { mine: string; theirs: string; choice: string }> = {
  write: { mine: "write the words", theirs: "write the words", choice: "Write the words" },
  draw: { mine: "draw the picture", theirs: "draw the picture", choice: "Draw the picture" },
  any: { mine: "keep going", theirs: "keep going", choice: "Either" },
};

const outcomes: Record<string, string> = {
  passed: "Turn passed!",
  failed: "That didn’t work. Please try again.",
  cant: "They can’t do that part there. Pick something they do, or another page.",
};

function key(person: TurnCandidate["person"]): string {
  return person.kind === "child" ? `child:${person.childProfileId}` : `parent:${person.parentUserId}`;
}

/** "Draw the picture on page 6" / "keep going on this book". */
export function turnSentence(turn: Pick<TurnView, "task" | "pageNumber">, whose: "mine" | "theirs"): string {
  const what = taskWords[turn.task][whose];
  return turn.pageNumber === null ? `${what} anywhere in the book` : `${what} on page ${turn.pageNumber}`;
}

interface Props {
  readonly bookId: string;
  /** The page the editor is on (1-based): the default page to pass, and where the form comes back to. */
  readonly number: number;
  readonly pageCount: number;
  readonly turn: TurnView | null;
  readonly candidates: readonly TurnCandidate[];
  readonly canPass: boolean;
  /** The `turn` outcome from the URL, if any. */
  readonly outcome?: string;
}

export function TurnPanel({ bookId, number, pageCount, turn, candidates, canPass, outcome }: Props) {
  const nextName = turn ? candidates.find((c) => key(c.person) === key(turn.next))?.name : undefined;
  const others = candidates.filter((c) => !c.isMe);
  const message = outcome ? outcomes[outcome] : undefined;
  if (!turn && !canPass && !message) return null;
  return (
    <section aria-label="Taking turns" className="mx-auto mb-4 flex max-w-[720px] flex-col gap-3">
      {message && outcome === "cant" ? (
        <p role="status" className="rounded-2xl bg-white px-4 py-3 text-[17px]">
          {message}
        </p>
      ) : message ? (
        <FlashToast topic="turn" tone={outcome === "failed" ? "error" : "success"} message={message} />
      ) : null}
      {turn?.isMine ? (
        <div data-testid="your-turn" className="flex items-center gap-4 rounded-[26px] border-[3px] border-marigold bg-[#FDEFD3] px-5 py-4">
          <div className="flex-1">
            <h2 className="font-story text-[28px] font-semibold">Your turn!</h2>
            <p className="text-[17px]">Now you {turnSentence(turn, "mine")}.</p>
          </div>
          <HearItButton text={`Your turn! Now you ${turnSentence(turn, "mine")}.`} />
        </div>
      ) : turn ? (
        <p data-testid="their-turn" className="rounded-2xl bg-white px-4 py-3 text-[17px]">
          It’s {nextName ?? "someone else"}’s turn to {turnSentence(turn, "theirs")}.
        </p>
      ) : null}
      {canPass && others.length > 0 ? (
        <details className="rounded-[22px] border-2 border-dashed border-line bg-white p-4">
          <summary className={`min-h-12 cursor-pointer content-center font-story text-[20px] font-semibold ${focus}`}>Pass the turn</summary>
          <form action={passTurnAction} className="mt-3 flex flex-col gap-4">
            <input type="hidden" name="bookId" value={bookId} />
            <input type="hidden" name="fromPage" value={number} />
            <fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
              <legend className="mb-1 p-0 text-[16px] font-bold">Who goes next?</legend>
              {others.map((c, i) => (
                <label key={key(c.person)} className="flex min-h-12 items-center gap-3 rounded-xl border-2 border-line px-3 text-[17px]">
                  <input type="radio" name="next" value={key(c.person)} defaultChecked={i === 0} required className="h-5 w-5" />
                  {c.name}
                  {c.does === "both" ? null : <span className="text-ink-muted">· {c.does === "write" ? "writes" : "draws"}</span>}
                </label>
              ))}
            </fieldset>
            <fieldset className="m-0 flex flex-wrap gap-2 border-0 p-0">
              <legend className="mb-1 p-0 text-[16px] font-bold">What do they do?</legend>
              {(Object.keys(taskWords) as TurnTask[]).map((t) => (
                <label key={t} className="flex min-h-12 items-center gap-2 rounded-xl border-2 border-line px-3 text-[17px]">
                  <input type="radio" name="task" value={t} defaultChecked={t === "any"} className="h-5 w-5" />
                  {taskWords[t].choice}
                </label>
              ))}
            </fieldset>
            <label className="flex flex-col gap-1 text-[16px] font-bold">
              Which page?
              <select name="pageNumber" defaultValue={String(number)} className="min-h-12 rounded-xl border-2 border-line px-3 font-normal">
                <option value="">Anywhere in the book</option>
                {Array.from({ length: pageCount }, (_, i) => (
                  <option key={i + 1} value={String(i + 1)}>
                    Page {i + 1}
                  </option>
                ))}
              </select>
            </label>
            <p className="text-[14px] text-ink-muted">Turn alerts go only to grown-ups’ accounts, never to a child.</p>
            <button type="submit" className={`min-h-12 self-start rounded-xl bg-ink px-5 font-bold text-white ${focus}`}>
              Pass the turn
            </button>
          </form>
        </details>
      ) : null}
    </section>
  );
}
