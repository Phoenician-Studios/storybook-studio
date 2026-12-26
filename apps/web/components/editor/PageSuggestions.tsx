import type { SuggestionSticker, SuggestionView } from "@storybook-studio/db/access";
import { FlashToast } from "@/components/toast/FlashToast";
import { createSuggestionAction } from "@/lib/editor/suggestionActions";
import { HearItButton } from "./HearItButton";
import { SuggestionDecision } from "./SuggestionDecision";

// Suggestions on a page (SS-90, product plan §4 "Suggestions, not
// overwrites"). The child whose page it is sees each grown-up's suggestion
// with big buttons to use it or say no thanks; grown-ups get a form to leave
// one. Who may do what comes from the server (getPageAbilities); the actions
// check it again.

export const stickerEmoji: Record<SuggestionSticker, string> = {
  star: "⭐",
  heart: "❤️",
  lightbulb: "💡",
  question: "❓",
  thumbs_up: "👍",
};

const stickerNames: Record<SuggestionSticker, string> = {
  star: "Star",
  heart: "Heart",
  lightbulb: "Idea",
  question: "Question",
  thumbs_up: "Thumbs up",
};

const outcomes: Record<string, string> = {
  sent: "Your suggestion is on the page. The child decides whether to use it.",
  not_sent: "That suggestion couldn’t be sent. Try saying it a different way.",
  failed: "That didn’t work. Please try again.",
  dismissed: "Okay! It’s gone.",
  used: "Done! Those words are on your page now.",
};

interface Props {
  readonly bookId: string;
  readonly pageId: string;
  readonly number: number;
  readonly suggestions: readonly SuggestionView[];
  readonly canSuggest: boolean;
  readonly canDecide: boolean;
  /** May change the page's words, so may take new words (SS-87 roles). */
  readonly canTakeWords: boolean;
  /** The `suggestion` outcome from the URL, if any. */
  readonly outcome?: string;
}

function from(s: SuggestionView): string {
  return s.fromFamily ? "A grown-up in your family" : "An invited grown-up";
}

export function PageSuggestions({ bookId, pageId, number, suggestions, canSuggest, canDecide, canTakeWords, outcome }: Props) {
  const message = outcome ? outcomes[outcome] : undefined;
  if (suggestions.length === 0 && !canSuggest && !message) return null;
  return (
    <section aria-labelledby="suggestions-h" className="mx-auto mt-6 flex max-w-[720px] flex-col gap-4">
      <h2 id="suggestions-h" className="font-story text-[24px] font-semibold">
        Suggestions
      </h2>
      {message && outcome === "not_sent" ? (
        <p role="status" className="rounded-2xl bg-white px-4 py-3 text-[17px]">
          {message}
        </p>
      ) : message ? (
        <FlashToast topic="suggestion" tone={outcome === "failed" ? "error" : "success"} message={message} />
      ) : null}

      {suggestions.length > 0 ? (
        <ul className="flex flex-col gap-3">
          {suggestions.map((s) => (
            <li key={s.id} className="flex flex-col gap-3 rounded-[20px] border-2 border-marigold bg-white p-4">
              <p className="text-[16px] font-bold text-ink-muted">
                {s.sticker ? (
                  <span role="img" aria-label={stickerNames[s.sticker]} className="mr-2 text-[28px]">
                    {stickerEmoji[s.sticker]}
                  </span>
                ) : null}
                {from(s)} {s.kind === "words" ? "suggests these words:" : "says:"}
              </p>
              <p className="font-story text-[22px] leading-snug">{s.text}</p>
              <div className="flex flex-wrap gap-2">
                <HearItButton text={s.text} />
                {canDecide ? (
                  <SuggestionDecision bookId={bookId} number={number} pageId={pageId} suggestionId={s.id} kind={s.kind} canTakeWords={canTakeWords} />
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      ) : null}

      {canSuggest ? (
        <form action={createSuggestionAction} className="flex flex-col gap-3 rounded-[20px] border-2 border-line bg-white p-4">
          <input type="hidden" name="bookId" value={bookId} />
          <input type="hidden" name="number" value={number} />
          <input type="hidden" name="pageId" value={pageId} />
          <p className="text-[16px] text-ink-muted">
            Suggest instead of changing the page: the child decides whether to use it, so the page stays theirs.
          </p>
          <fieldset className="flex flex-wrap gap-4">
            <legend className="sr-only">Kind of suggestion</legend>
            <label className="flex min-h-12 items-center gap-2">
              <input type="radio" name="kind" value="words" defaultChecked /> New words for the page
            </label>
            <label className="flex min-h-12 items-center gap-2">
              <input type="radio" name="kind" value="note" /> A note
            </label>
          </fieldset>
          <label className="flex flex-col gap-1">
            <span className="font-bold">Your suggestion</span>
            <textarea name="text" required maxLength={2000} rows={3} className="rounded-xl border-2 border-line p-3" />
          </label>
          <label className="flex flex-wrap items-center gap-2">
            <span>Sticker (notes only)</span>
            <select name="sticker" defaultValue="" className="min-h-12 rounded-xl border-2 border-line px-3">
              <option value="">None</option>
              {(Object.keys(stickerEmoji) as SuggestionSticker[]).map((k) => (
                <option key={k} value={k}>
                  {stickerEmoji[k]} {stickerNames[k]}
                </option>
              ))}
            </select>
          </label>
          <button type="submit" className="min-h-12 self-start rounded-xl bg-teal px-4 font-bold text-white">
            Leave suggestion
          </button>
        </form>
      ) : null}
    </section>
  );
}
