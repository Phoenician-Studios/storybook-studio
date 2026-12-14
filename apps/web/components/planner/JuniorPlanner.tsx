"use client";

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { rollDice, isDiceStep, type DiceRoll } from "@/lib/planner/idea-dice";
import { answerLabel, cardFor, juniorCards, promptFor } from "@/lib/planner/junior-cards";
import { promptAudio } from "@/lib/planner/prompt-audio";
import {
  answer,
  emptyJuniorPlan,
  isAnswered,
  isComplete,
  juniorSteps,
  maxTypedAnswerLength,
  nextUnanswered,
  type Answer,
  type JuniorStep,
  type StoryPlan,
} from "@/lib/planner/story-plan";

/**
 * The Junior story spine: five cards, one question at a time. A saved plan
 * opens at its first unanswered card; each answer goes to `onPlanChange`
 * (the page saves it). Without it, the plan lives in this tab.
 */
export function JuniorPlanner({
  initialPlan = emptyJuniorPlan,
  onPlanChange,
  whenComplete,
  roll = rollDice,
}: {
  initialPlan?: StoryPlan;
  onPlanChange?: (plan: StoryPlan) => void;
  /** Shown under the summary once every card is answered (making the pages, SS-70). */
  whenComplete?: (plan: StoryPlan) => ReactNode;
  /** Tests pass a fixed roll. */
  roll?: () => DiceRoll;
}) {
  const [plan, setPlan] = useState<StoryPlan>(initialPlan);
  // The last dice roll. Its ideas are prompts on the cards, never the child's answers.
  const [dice, setDice] = useState<DiceRoll | null>(null);
  const [step, setStep] = useState<JuniorStep | "done">(() => nextUnanswered(initialPlan) ?? "done");
  // After the child moves to another card, focus goes to its question, so
  // keyboard and screen-reader users land on (and hear) the new step.
  const [moved, setMoved] = useState(false);
  const go = (next: JuniorStep | "done") => {
    setMoved(true);
    setStep(next);
  };

  return (
    <div className="flex flex-col gap-4">
      <Spine plan={plan} current={step} onPick={go} />
      {step === "done" ? (
        <>
          <Summary plan={plan} onChange={go} focusHeading={moved} />
          {whenComplete && isComplete(plan) ? whenComplete(plan) : null}
        </>
      ) : (
        <QuestionCard
          key={step}
          step={step}
          plan={plan}
          onAnswer={(value) => {
            const next = answer(plan, step, value);
            setPlan(next);
            onPlanChange?.(next);
          }}
          focusHeading={moved}
          diceIdea={dice && isDiceStep(step) ? dice[step] : undefined}
          onRoll={isDiceStep(step) ? () => setDice(roll()) : undefined}
          onBack={() => go(previousStep(step) ?? step)}
          onNext={() => go(nextStepAfter(step) ?? "done")}
        />
      )}
    </div>
  );
}

function Spine({
  plan,
  current,
  onPick,
}: {
  plan: StoryPlan;
  current: JuniorStep | "done";
  onPick: (step: JuniorStep) => void;
}) {
  return (
    <ol aria-label="Story spine" className="grid list-none grid-cols-5 gap-2.5 p-0">
      {juniorCards.map((card) => {
        const label = answerLabel(card.step, plan.answers[card.step]);
        const isCurrent = card.step === current;
        return (
          <li key={card.step} aria-current={isCurrent ? "step" : undefined}>
            <button
              type="button"
              onClick={() => onPick(card.step)}
              className={`flex min-h-[96px] w-full flex-col items-center justify-center gap-1.5 rounded-[20px] p-2.5 text-center focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-teal ${
                isCurrent
                  ? "border-4 border-marigold bg-[#FDEFD3]"
                  : label
                    ? "border-[3px] border-[#9FD2CC] bg-white"
                    : "border-[3px] border-dashed border-field bg-paper text-ink-muted"
              }`}
            >
              <span className="text-[13px] font-bold">{card.name}</span>
              <span className="font-story text-[16px] font-semibold break-words">
                {label ?? (isCurrent ? "Now!" : "Later")}
              </span>
            </button>
          </li>
        );
      })}
    </ol>
  );
}

function QuestionCard({
  step,
  plan,
  onAnswer,
  onBack,
  onNext,
  focusHeading,
  diceIdea,
  onRoll,
}: {
  step: JuniorStep;
  plan: StoryPlan;
  focusHeading: boolean;
  /** An idea from the dice for this card, shown as a prompt only. */
  diceIdea: string | undefined;
  /** Rolls the idea dice (hero, place and problem cards only). */
  onRoll: (() => void) | undefined;
  onAnswer: (value: Answer) => void;
  onBack: () => void;
  onNext: () => void;
}) {
  const card = cardFor(step);
  const current = plan.answers[step];
  const [writing, setWriting] = useState(current?.kind === "typed");
  const inputId = useId();
  const audio = promptAudio[step];
  const next = nextStepAfter(step);
  const answered = isAnswered(current);
  const heading = useFocusOnMount<HTMLHeadingElement>(focusHeading);

  return (
    <section
      aria-labelledby={`${inputId}-q`}
      className="flex flex-col gap-4 rounded-[28px] bg-white p-6 shadow-[0_8px_24px_rgba(30,39,64,.10)]"
    >
      <div className="flex items-center gap-3.5">
        <h1 ref={heading} tabIndex={-1} id={`${inputId}-q`} className="flex-1 font-story text-[36px] font-semibold leading-tight outline-none">
          {promptFor(card, plan.answers.hero)}
        </h1>
        {audio ? (
          <button
            type="button"
            onClick={() => void new Audio(audio).play()}
            className="inline-flex min-h-14 items-center gap-2 rounded-full bg-teal-soft px-[18px] text-[17px] font-bold text-teal-dark focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-teal"
          >
            Hear it
          </button>
        ) : null}
      </div>

      <p aria-live="polite" className="min-h-0 text-[18px]">
        {diceIdea ? (
          <>
            <span className="font-bold">Idea from the dice:</span> <span className="font-story text-[20px]">{diceIdea}</span>. Want to use it? Pick
            a picture or write your own idea.
          </>
        ) : null}
      </p>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {card.choices.map((choice) => {
          const picked = current?.kind === "choice" && current.choiceId === choice.id;
          return (
            <button
              key={choice.id}
              type="button"
              aria-pressed={picked}
              onClick={() => {
                setWriting(false);
                onAnswer({ kind: "choice", choiceId: choice.id });
              }}
              className={`relative flex min-h-[120px] flex-col items-center justify-center gap-2 rounded-[22px] p-2 text-ink focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-teal ${
                picked ? "border-4 border-teal bg-teal-soft" : "border-[3px] border-field bg-paper"
              }`}
            >
              <span aria-hidden="true" className="text-[44px] leading-none">
                {choice.picture}
              </span>
              <span className="text-[17px] font-bold">{choice.label}</span>
            </button>
          );
        })}
      </div>

      {writing ? (
        <div className="flex flex-col gap-2">
          <label htmlFor={inputId} className="text-[17px] font-bold">
            My own idea
          </label>
          {/* Browser spellcheck and autocorrect off: nothing may change the child's words. */}
          <textarea
            id={inputId}
            rows={2}
            maxLength={maxTypedAnswerLength}
            autoFocus
            spellCheck={false}
            autoCorrect="off"
            autoCapitalize="off"
            autoComplete="off"
            data-gramm="false"
            value={current?.kind === "typed" ? current.text : ""}
            onChange={(e) => onAnswer({ kind: "typed", text: e.target.value })}
            className="rounded-[18px] border-[3px] border-field bg-paper p-3 font-story text-[24px] text-ink focus:border-teal focus:outline-none"
          />
        </div>
      ) : (
        <div className="flex flex-wrap gap-3">
          <button
            type="button"
            onClick={() => setWriting(true)}
            className="inline-flex min-h-[60px] items-center gap-2.5 rounded-[18px] border-2 border-[#C9BBA3] bg-white px-5 text-[18px] font-bold text-ink focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-teal"
          >
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true">
              <path d="M4 20l4-1 11-11-3-3L5 16z" />
            </svg>
            Write my own idea
          </button>
          {onRoll ? <DiceButton onRoll={onRoll} /> : null}
        </div>
      )}

      <div className="mt-2 flex items-center justify-between gap-3">
        {previousStep(step) ? (
          <button
            type="button"
            onClick={onBack}
            className="min-h-14 rounded-[18px] border-2 border-[#C9BBA3] bg-white px-5 text-[17px] font-bold text-ink focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-teal"
          >
            Back
          </button>
        ) : (
          <span />
        )}
        <button
          type="button"
          disabled={!answered}
          onClick={onNext}
          className="min-h-14 rounded-[18px] bg-teal px-6 text-[18px] font-bold text-white disabled:opacity-40 focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-ink"
        >
          {next ? `Next: ${promptFor(cardFor(next), plan.answers.hero)}` : "See my story plan"}
        </button>
      </div>
    </section>
  );
}

function DiceButton({ onRoll }: { onRoll: () => void }) {
  return (
    <button
      type="button"
      onClick={onRoll}
      className="inline-flex min-h-[60px] items-center gap-2.5 rounded-[18px] border-2 border-[#C9BBA3] bg-white px-5 text-[18px] font-bold text-ink focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-teal"
    >
      <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
        <rect x="4" y="4" width="16" height="16" rx="4" />
        <circle cx="9" cy="9" r="1.4" fill="currentColor" />
        <circle cx="15" cy="15" r="1.4" fill="currentColor" />
        <circle cx="15" cy="9" r="1.4" fill="currentColor" />
        <circle cx="9" cy="15" r="1.4" fill="currentColor" />
      </svg>
      Idea dice
    </button>
  );
}

function Summary({
  plan,
  onChange,
  focusHeading,
}: {
  plan: StoryPlan;
  onChange: (step: JuniorStep) => void;
  focusHeading: boolean;
}) {
  const heading = useFocusOnMount<HTMLHeadingElement>(focusHeading);
  return (
    <section aria-labelledby="plan-summary" className="flex flex-col gap-4 rounded-[28px] bg-white p-6">
      <h1 ref={heading} tabIndex={-1} id="plan-summary" className="font-story text-[32px] font-semibold outline-none">
        {isComplete(plan) ? "Your story plan is ready!" : "Your story plan so far"}
      </h1>
      <ul className="flex list-none flex-col gap-2 p-0">
        {juniorCards.map((card) => (
          <li key={card.step} className="flex items-center gap-3 rounded-[18px] bg-paper p-3">
            <span className="w-24 text-[15px] font-bold text-ink-muted">{card.name}</span>
            <span className="flex-1 font-story text-[20px] break-words">
              {answerLabel(card.step, plan.answers[card.step]) ?? "Not yet"}
            </span>
            <button
              type="button"
              aria-label={`Change ${card.name.toLowerCase()}`}
              onClick={() => onChange(card.step)}
              className="min-h-12 rounded-[14px] border-2 border-[#C9BBA3] bg-white px-4 text-[16px] font-bold focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-teal"
            >
              Change
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Focuses the element when it mounts, if asked (not on the page's first render). */
function useFocusOnMount<T extends HTMLElement>(enabled: boolean) {
  const ref = useRef<T>(null);
  useEffect(() => {
    // Each card and the summary mount fresh when the step changes, so this runs once per step.
    if (enabled) ref.current?.focus();
  }, [enabled]);
  return ref;
}

function nextStepAfter(step: JuniorStep): JuniorStep | null {
  return juniorSteps[juniorSteps.indexOf(step) + 1] ?? null;
}

function previousStep(step: JuniorStep): JuniorStep | null {
  const i = juniorSteps.indexOf(step);
  return i > 0 ? (juniorSteps[i - 1] ?? null) : null;
}
