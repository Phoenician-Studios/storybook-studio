"use client";

import { DndContext, PointerSensor, closestCorners, useDroppable, useSensor, useSensors, type DragEndEvent } from "@dnd-kit/core";
import { SortableContext, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import {
  addCard,
  boardColumns,
  canAddCard,
  columnNames,
  editCard,
  emptyExplorerPlan,
  findCard,
  isBoardReady,
  MAX_CARD_TEXT,
  MAX_FIELD_TEXT,
  moveCard,
  removeCard,
  setCharacter,
  setSetting,
  storyTypeInfo,
  storyTypes,
  toggleStoryType,
  type BoardCard,
  type BoardColumn,
} from "@/lib/planner/explorer-plan";
import { type AnyBoardPlan, boardPrompts, isParentPlan, parentTemplateInfo, parentTemplates, setTemplate, templateOf } from "@/lib/planner/parent-plan";

const focus = "focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-teal";
const typedHelpOff = { spellCheck: false, autoCorrect: "off", autoCapitalize: "off", "data-gramm": "false" } as const;
const columnColors: Readonly<Record<BoardColumn, string>> = { beginning: "bg-[#FDEFD3]", middle: "bg-teal-soft", end: "bg-[#F7D1DA]" };

/**
 * The Explorer planner (SS-68): a character sheet, a setting, story types
 * and a beginning, middle and end board. Cards move by dragging their handle
 * (finger, mouse or stylus) or with the move buttons (keyboard and switch
 * users). Everything typed is kept exactly as entered; nothing changes the
 * child's words.
 *
 * The parent board (SS-69) is the same board for a parent writing their own
 * book, with a template on top. A template only changes the prompts: it fills
 * in no field and no card, and there is nothing here that writes the book.
 */
export function ExplorerPlanner({
  initialPlan = emptyExplorerPlan,
  onPlanChange,
  whenReady,
  newId = () => crypto.randomUUID(),
}: {
  initialPlan?: AnyBoardPlan;
  onPlanChange?: (plan: AnyBoardPlan) => void;
  /** Shown under the board once it has a character and a card in each part (making the pages, SS-70). */
  whenReady?: (plan: AnyBoardPlan) => ReactNode;
  /** Tests pass fixed IDs. */
  newId?: () => string;
}) {
  const [plan, setPlan] = useState<AnyBoardPlan>(initialPlan);
  const [announcement, setAnnouncement] = useState("");
  // When a move takes away the button that was pressed (a card moved to
  // another column remounts there; one moved to the top or bottom loses its
  // up or down button), the card's text box takes focus, so keyboard and
  // switch users carry on from the card they moved.
  const [focusCard, setFocusCard] = useState<string | null>(null);
  const template = templateOf(plan);
  const tips = template ? parentTemplateInfo[template] : null;
  const update = (next: AnyBoardPlan) => {
    setPlan(next);
    onPlanChange?.(next);
  };
  const move = (id: string, to: { column: BoardColumn; index: number }) => {
    const next = moveCard(plan, id, to);
    if (next === plan) return;
    update(next);
    const at = findCard(next, id);
    if (at) setAnnouncement(`Card moved to ${columnNames[at.column]}, place ${at.index + 1}.`);
  };
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }));
  const onDragEnd = ({ active, over }: DragEndEvent) => {
    if (!over || active.id === over.id) return;
    const overId = String(over.id);
    const target = (boardColumns as readonly string[]).includes(overId)
      ? { column: overId as BoardColumn, index: plan.answers.board[overId as BoardColumn].length }
      : findCard(plan, overId);
    if (target) move(String(active.id), target);
  };

  return (
    <div className="flex flex-col gap-4">
      {isParentPlan(plan) ? (
        <section aria-labelledby="template-h" className="flex flex-col gap-3 rounded-[22px] bg-white p-5">
          <h2 id="template-h" className="font-story text-[24px] font-semibold">
            Start from a template <span className="text-[16px] font-normal text-ink-muted">(you can skip this)</span>
          </h2>
          <p id="template-about" className="text-[16px] text-ink-muted">
            A template gives you questions to plan with. It doesn’t write anything: every word in the book is yours.
          </p>
          <div role="group" aria-labelledby="template-h" aria-describedby="template-about" className="flex flex-wrap gap-2">
            {parentTemplates.map((t) => {
              const on = plan.answers.template === t;
              return (
                <button
                  key={t}
                  type="button"
                  aria-pressed={on}
                  onClick={() => update(setTemplate(plan, on ? null : t))}
                  className={`min-h-12 rounded-[14px] border-2 px-4 text-[16px] font-bold ${on ? "border-teal bg-teal-soft" : "border-line bg-paper"} ${focus}`}
                >
                  {parentTemplateInfo[t].name}
                </button>
              );
            })}
          </div>
          {tips ? <p className="text-[16px]">{tips.about}</p> : null}
        </section>
      ) : null}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <section aria-labelledby="character-h" className="flex flex-col gap-3 rounded-[22px] bg-white p-5">
          <h2 id="character-h" className="font-story text-[24px] font-semibold">
            Your main character
          </h2>
          {tips ? <p className="text-[16px] text-ink-muted">{tips.characterTip}</p> : null}
          <Field label="Name" value={plan.answers.character.name} onChange={(v) => update(setCharacter(plan, "name", v))} />
          <Field multiline label="What are they like?" value={plan.answers.character.traits} onChange={(v) => update(setCharacter(plan, "traits", v))} />
          <Field multiline label="What do they want?" value={plan.answers.character.wants} onChange={(v) => update(setCharacter(plan, "wants", v))} />
        </section>
        <section aria-labelledby="setting-h" className="flex flex-col gap-3 rounded-[22px] bg-white p-5">
          <h2 id="setting-h" className="font-story text-[24px] font-semibold">
            Setting
          </h2>
          {tips ? <p className="text-[16px] text-ink-muted">{tips.settingTip}</p> : null}
          <Field multiline label="Where does it happen?" value={plan.answers.setting.place} onChange={(v) => update(setSetting(plan, "place", v))} />
          <Field multiline label="When does it happen?" value={plan.answers.setting.when} onChange={(v) => update(setSetting(plan, "when", v))} />
        </section>
      </div>

      <section aria-labelledby="type-h" className="flex flex-col gap-3 rounded-[22px] bg-white p-5">
        <h2 id="type-h" className="font-story text-[24px] font-semibold">
          What kind of story? <span className="text-[16px] font-normal text-ink-muted">(pick as many as you like, or skip this)</span>
        </h2>
        <div role="group" aria-labelledby="type-h" className="flex flex-wrap gap-2">
          {storyTypes.map((type) => {
            const on = plan.answers.storyTypes.includes(type);
            return (
              <button
                key={type}
                type="button"
                aria-pressed={on}
                onClick={() => update(toggleStoryType(plan, type))}
                className={`min-h-12 rounded-full border-2 px-5 text-[17px] font-bold ${on ? "border-teal bg-teal-soft" : "border-line bg-paper"} ${focus}`}
              >
                {storyTypeInfo[type].name}
              </button>
            );
          })}
        </div>
      </section>

      <section aria-labelledby="board-h" className="flex flex-col gap-3 rounded-[22px] bg-white p-5">
        <h2 id="board-h" className="font-story text-[24px] font-semibold">
          Plot board
        </h2>
        <DndContext sensors={sensors} collisionDetection={closestCorners} onDragEnd={onDragEnd}>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
            {boardColumns.map((column, c) => (
              <Column
                key={column}
                column={column}
                prompts={boardPrompts(plan, column)}
                cards={plan.answers.board[column]}
                canAdd={canAddCard(plan, column)}
                onAdd={() => update(addCard(plan, column, newId()))}
                onEdit={(id, text) => update(editCard(plan, id, text))}
                onRemove={(id, neighbour) => {
                  update(removeCard(plan, id));
                  // The removed card's button goes with it: focus the next card, or "Add card" when none is left.
                  setFocusCard(neighbour ?? `add:${column}`);
                }}
                onMove={(id, index) => {
                  move(id, { column, index });
                  // At the top or bottom the pressed button disappears: focus the card's text box instead.
                  if (index === 0 || index === plan.answers.board[column].length - 1) setFocusCard(id);
                }}
                onMoveColumn={(id, step) => {
                  const to = boardColumns[c + step];
                  if (!to) return;
                  move(id, { column: to, index: plan.answers.board[to].length });
                  setFocusCard(id);
                }}
                focusCard={focusCard}
                onFocused={() => setFocusCard(null)}
                isFirstColumn={c === 0}
                isLastColumn={c === boardColumns.length - 1}
              />
            ))}
          </div>
        </DndContext>
        <p role="status" aria-live="polite" className="sr-only">
          {announcement}
        </p>
      </section>

      {whenReady && isBoardReady(plan) ? whenReady(plan) : null}
    </div>
  );
}

/** One answer. A multiline one starts at two lines, grows with its text where the browser can, and drags taller. */
function Field({ label, value, onChange, multiline = false }: { label: string; value: string; onChange: (value: string) => void; multiline?: boolean }) {
  const id = useId();
  const box = `w-full rounded-[14px] border-2 border-line bg-paper px-3 text-[18px] ${focus}`;
  const shared = { id, value, maxLength: MAX_FIELD_TEXT, ...typedHelpOff };
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-[16px] font-bold">
        {label}
      </label>
      {multiline ? (
        <textarea {...shared} rows={2} onChange={(e) => onChange(e.target.value)} className={`${box} field-sizing-content min-h-20 resize-y py-2`} />
      ) : (
        <input {...shared} onChange={(e) => onChange(e.target.value)} className={`${box} min-h-12`} />
      )}
    </div>
  );
}

function Column({
  column,
  prompts,
  cards,
  canAdd,
  onAdd,
  onEdit,
  onRemove,
  onMove,
  onMoveColumn,
  isFirstColumn,
  isLastColumn,
  focusCard,
  onFocused,
}: {
  column: BoardColumn;
  prompts: readonly string[];
  cards: readonly BoardCard[];
  canAdd: boolean;
  onAdd: () => void;
  onEdit: (id: string, text: string) => void;
  onRemove: (id: string, neighbour: string | undefined) => void;
  onMove: (id: string, index: number) => void;
  onMoveColumn: (id: string, step: -1 | 1) => void;
  isFirstColumn: boolean;
  isLastColumn: boolean;
  focusCard: string | null;
  onFocused: () => void;
}) {
  const { setNodeRef } = useDroppable({ id: column });
  const headingId = useId();
  const addButton = useRef<HTMLButtonElement>(null);
  const focusAdd = focusCard === `add:${column}`;
  useEffect(() => {
    if (!focusAdd) return;
    addButton.current?.focus();
    onFocused();
  }, [focusAdd, onFocused]);
  return (
    <div ref={setNodeRef} className="flex min-h-40 flex-col gap-2 rounded-[18px] bg-paper p-3">
      <h3 id={headingId} className="text-[15px] font-bold tracking-wide text-ink-muted uppercase">
        {columnNames[column]}
      </h3>
      {prompts.map((prompt) => (
        <p key={prompt} className="text-[15px] text-ink-muted">
          {prompt}
        </p>
      ))}
      <SortableContext items={cards.map((c) => c.id)} strategy={verticalListSortingStrategy}>
        <ol aria-labelledby={headingId} className="flex list-none flex-col gap-2 p-0">
          {cards.map((card, i) => (
            <Card
              key={card.id}
              card={card}
              column={column}
              position={i}
              color={columnColors[column]}
              onEdit={(text) => onEdit(card.id, text)}
              onRemove={() => onRemove(card.id, (cards[i + 1] ?? cards[i - 1])?.id)}
              onUp={i > 0 ? () => onMove(card.id, i - 1) : undefined}
              onDown={i < cards.length - 1 ? () => onMove(card.id, i + 1) : undefined}
              onPrevious={isFirstColumn ? undefined : () => onMoveColumn(card.id, -1)}
              onNext={isLastColumn ? undefined : () => onMoveColumn(card.id, 1)}
              takeFocus={focusCard === card.id}
              onFocused={onFocused}
            />
          ))}
        </ol>
      </SortableContext>
      <button
        ref={addButton}
        type="button"
        aria-label={`Add card to ${columnNames[column]}`}
        onClick={onAdd}
        disabled={!canAdd}
        className={`min-h-12 rounded-[14px] border-2 border-dashed border-[#D8CCB6] text-[16px] font-bold text-ink-muted disabled:opacity-50 ${focus}`}
      >
        + Add card
      </button>
    </div>
  );
}

function Card({
  card,
  column,
  position,
  color,
  onEdit,
  onRemove,
  onUp,
  onDown,
  onPrevious,
  onNext,
  takeFocus = false,
  onFocused,
}: {
  card: BoardCard;
  column: BoardColumn;
  position: number;
  color: string;
  onEdit: (text: string) => void;
  onRemove: () => void;
  onUp?: () => void;
  onDown?: () => void;
  onPrevious?: () => void;
  onNext?: () => void;
  takeFocus?: boolean;
  onFocused?: () => void;
}) {
  const text = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (!takeFocus) return;
    text.current?.focus();
    onFocused?.();
  }, [takeFocus, onFocused]);
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({ id: card.id });
  const name = `${columnNames[column]} card ${position + 1}`;
  const small = `grid h-12 w-12 place-items-center rounded-[12px] bg-white/70 text-[18px] font-bold ${focus}`;
  return (
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      className={`flex flex-col gap-2 rounded-[14px] p-2 ${color} ${isDragging ? "opacity-70 shadow-lg" : ""}`}
    >
      <div className="flex items-start gap-2">
        <button
          type="button"
          ref={setActivatorNodeRef}
          {...attributes}
          {...listeners}
          // Keyboard users move cards with the buttons below; the handle is for dragging.
          tabIndex={-1}
          aria-hidden="true"
          className="grid h-12 w-8 shrink-0 cursor-grab touch-none place-items-center text-ink-muted"
        >
          <svg width="16" height="24" viewBox="0 0 16 24" fill="currentColor" aria-hidden="true">
            <circle cx="5" cy="6" r="2" />
            <circle cx="11" cy="6" r="2" />
            <circle cx="5" cy="12" r="2" />
            <circle cx="11" cy="12" r="2" />
            <circle cx="5" cy="18" r="2" />
            <circle cx="11" cy="18" r="2" />
          </svg>
        </button>
        <textarea
          ref={text}
          aria-label={name}
          rows={2}
          value={card.text}
          maxLength={MAX_CARD_TEXT}
          onChange={(e) => onEdit(e.target.value)}
          className={`min-h-12 flex-1 resize-none rounded-[10px] bg-white/80 p-2 text-[16px] ${focus}`}
          {...typedHelpOff}
        />
      </div>
      <div className="flex flex-wrap gap-1">
        {onUp ? (
          <button type="button" aria-label={`Move ${name} up`} onClick={onUp} className={small}>
            ↑
          </button>
        ) : null}
        {onDown ? (
          <button type="button" aria-label={`Move ${name} down`} onClick={onDown} className={small}>
            ↓
          </button>
        ) : null}
        {onPrevious ? (
          <button type="button" aria-label={`Move ${name} to the column before`} onClick={onPrevious} className={small}>
            ←
          </button>
        ) : null}
        {onNext ? (
          <button type="button" aria-label={`Move ${name} to the next column`} onClick={onNext} className={small}>
            →
          </button>
        ) : null}
        <button type="button" aria-label={`Remove ${name}`} onClick={onRemove} className={`${small} ml-auto`}>
          ✕
        </button>
      </div>
    </li>
  );
}
