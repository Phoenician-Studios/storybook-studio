"use client";

import { DndContext, DragOverlay, PointerSensor, closestCorners, useDroppable, useSensor, useSensors, type DragEndEvent } from "@dnd-kit/core";
import { SortableContext, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { useEffect, useId, useRef, useState } from "react";
import { AiHelperLabel } from "@/components/ai/AiHelperLabel";
import type { AiLabelView } from "@/components/ai/types";
import {
  addCard,
  boardColumns,
  canAddCard,
  columnNames,
  editCard,
  findCard,
  MAX_CARD_TEXT,
  moveCard,
  removeCard,
  type BoardCard,
  type BoardColumn,
} from "@/lib/planner/explorer-plan";
import { type AnyBoardPlan, boardPrompts } from "@/lib/planner/parent-plan";
import { plotArt } from "./art/sceneArt";
import { PaintIn } from "./PaintIn";
import { fieldBorder, plannerFocus, typedHelpOff } from "./plannerStyles";

const stage: Readonly<Record<BoardColumn, string>> = { beginning: "bg-marigold-soft", middle: "bg-teal-soft", end: "bg-cover-rose" };
/** Side by side, only the outer corners of the trail are round. */
const ends: Readonly<Record<BoardColumn, string>> = { beginning: "md:rounded-r-none", middle: "md:rounded-none", end: "md:rounded-l-none" };
const sceneEnds: Readonly<Record<BoardColumn, string>> = { beginning: "md:rounded-tr-none", middle: "md:rounded-t-none", end: "md:rounded-tl-none" };
const tape: Readonly<Record<BoardColumn, string>> = { beginning: "bg-marigold", middle: "bg-[#7cc4bd]", end: "bg-[#e58fa3]" };

/**
 * The beginning, middle and end, side by side as one trail (SS-68, SS-228).
 * Cards move by dragging their handle (finger, mouse or stylus) or with the
 * move buttons (keyboard and switch users). A part's scene gets its colours
 * once one of its cards has words.
 *
 * The board is optional (SS-239), so it stays closed until the author opens it
 * or something is on it. A card from an AI storyline keeps the AI helper label.
 */
export function PlotBoard({
  plan,
  update,
  newId,
  open,
  onToggle,
  aiLabel,
}: {
  plan: AnyBoardPlan;
  update: (next: AnyBoardPlan) => void;
  newId: () => string;
  open: boolean;
  onToggle: () => void;
  aiLabel?: AiLabelView;
}) {
  // A fixed ID, so the server and the browser render the same markup.
  const dndId = useId();
  const [announcement, setAnnouncement] = useState("");
  // When a move takes away the button that was pressed (a card moved to
  // another column remounts there; one moved to the top or bottom loses its
  // up or down button), the card's text box takes focus, so keyboard and
  // switch users carry on from the card they moved.
  const [focusCard, setFocusCard] = useState<string | null>(null);
  const move = (id: string, to: { column: BoardColumn; index: number }) => {
    const next = moveCard(plan, id, to);
    if (next === plan) return;
    update(next);
    const at = findCard(next, id);
    if (at) setAnnouncement(`Card moved to ${columnNames[at.column]}, place ${at.index + 1}.`);
  };
  // The card being dragged, drawn under the finger wherever it goes.
  const [draggedId, setDraggedId] = useState<string | null>(null);
  const draggedFrom = draggedId ? findCard(plan, draggedId) : null;
  const dragged = draggedFrom ? plan.answers.board[draggedFrom.column][draggedFrom.index] : undefined;
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }));
  const onDragEnd = ({ active, over }: DragEndEvent) => {
    setDraggedId(null);
    if (!over || active.id === over.id) return;
    const overId = String(over.id);
    const target = (boardColumns as readonly string[]).includes(overId)
      ? { column: overId as BoardColumn, index: plan.answers.board[overId as BoardColumn].length }
      : findCard(plan, overId);
    if (target) move(String(active.id), target);
  };

  return (
    <section aria-labelledby="board-h" className="flex flex-col gap-4 rounded-[28px] bg-white p-3 sm:p-5 lg:p-7">
      <div className="flex flex-wrap items-center justify-between gap-3 px-2 pt-2 sm:p-0">
        <div className="flex flex-col gap-1">
          <h2 id="board-h" className="font-story text-[28px] leading-tight font-semibold">
            Plot board <span className="font-body text-[16px] font-normal text-ink-muted">(optional)</span>
          </h2>
          {open ? null : <p className="text-[17px]">Plan the beginning, middle and end yourself, or skip this and start writing.</p>}
        </div>
        <button
          type="button"
          aria-expanded={open}
          aria-controls="board-parts"
          onClick={onToggle}
          className={`min-h-14 rounded-[16px] border-2 border-ink/55 bg-white px-5 text-[17px] font-bold hover:bg-paper ${plannerFocus}`}
        >
          {open ? "Close the plot board" : "Open the plot board"}
        </button>
      </div>
      <div id="board-parts" hidden={!open}>
        <DndContext id={dndId} sensors={sensors} collisionDetection={closestCorners} onDragStart={({ active }) => setDraggedId(String(active.id))} onDragCancel={() => setDraggedId(null)} onDragEnd={onDragEnd}>
          <div className="grid grid-cols-1 gap-5 md:grid-cols-3 md:gap-0">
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
                aiLabel={aiLabel}
              />
            ))}
          </div>
          <DragOverlay dropAnimation={null}>
            {dragged ? (
              <div aria-hidden="true" className="min-h-28 rotate-2 cursor-grabbing rounded-[14px] bg-white p-4 pl-12 text-[17px] break-words whitespace-pre-wrap shadow-[0_14px_28px_rgba(30,39,64,.35)]">
                {dragged.text}
              </div>
            ) : null}
          </DragOverlay>
        </DndContext>
      </div>
      <p role="status" aria-live="polite" className="sr-only">
        {announcement}
      </p>
    </section>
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
  aiLabel,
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
  aiLabel?: AiLabelView;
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
    <div ref={setNodeRef} className={`flex min-h-40 flex-col gap-3 rounded-[20px] pb-4 ${ends[column]} ${stage[column]}`}>
      <div className={`relative h-28 overflow-hidden sm:h-40 md:h-28 rounded-t-[20px] ${sceneEnds[column]}`}>
        <PaintIn art={plotArt[column]} painted={cards.some((card) => card.text.trim() !== "")} viewBox="0 0 320 120" className="absolute inset-0" />
      </div>
      <h3 id={headingId} className="relative -mt-8 self-center rounded-full border-2 border-ink bg-white px-5 py-1 font-story text-[21px] leading-tight font-semibold">
        {columnNames[column]}
      </h3>
      <div className="flex flex-col gap-1.5 px-4">
        {prompts.map((prompt) => (
          <p key={prompt} className="text-[16px] leading-snug">
            {prompt}
          </p>
        ))}
      </div>
      <SortableContext items={cards.map((c) => c.id)} strategy={verticalListSortingStrategy}>
        <ol aria-labelledby={headingId} className="flex list-none flex-col gap-3 px-3 md:px-2 lg:px-3">
          {cards.map((card, i) => (
            <Card
              key={card.id}
              card={card}
              column={column}
              position={i}
              onEdit={(text) => onEdit(card.id, text)}
              onRemove={() => onRemove(card.id, (cards[i + 1] ?? cards[i - 1])?.id)}
              onUp={i > 0 ? () => onMove(card.id, i - 1) : undefined}
              onDown={i < cards.length - 1 ? () => onMove(card.id, i + 1) : undefined}
              onPrevious={isFirstColumn ? undefined : () => onMoveColumn(card.id, -1)}
              onNext={isLastColumn ? undefined : () => onMoveColumn(card.id, 1)}
              takeFocus={focusCard === card.id}
              onFocused={onFocused}
              aiLabel={aiLabel}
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
        className={`mx-3 flex min-h-14 items-center justify-center gap-2 rounded-[16px] border-2 border-dashed border-ink/55 bg-white/60 text-[17px] font-bold hover:bg-white disabled:opacity-50 ${plannerFocus}`}
      >
        <span aria-hidden="true" className="grid h-7 w-7 place-items-center rounded-full bg-teal text-white">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="4" strokeLinecap="round">
            <path d="M12 4v16M4 12h16" />
          </svg>
        </span>
        Add card
      </button>
    </div>
  );
}

function Card({
  card,
  column,
  position,
  onEdit,
  onRemove,
  onUp,
  onDown,
  onPrevious,
  onNext,
  takeFocus = false,
  onFocused,
  aiLabel,
}: {
  card: BoardCard;
  column: BoardColumn;
  position: number;
  onEdit: (text: string) => void;
  onRemove: () => void;
  onUp?: () => void;
  onDown?: () => void;
  onPrevious?: () => void;
  onNext?: () => void;
  takeFocus?: boolean;
  onFocused?: () => void;
  aiLabel?: AiLabelView;
}) {
  const text = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (!takeFocus) return;
    text.current?.focus();
    onFocused?.();
  }, [takeFocus, onFocused]);
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({ id: card.id });
  const name = `${columnNames[column]} card ${position + 1}`;
  const small = `grid h-12 w-12 place-items-center rounded-[12px] text-[20px] font-bold hover:bg-paper ${plannerFocus}`;
  return (
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      className={`relative flex flex-col gap-1 rounded-[14px] bg-white p-1.5 pt-4 lg:p-2 lg:pt-4 ${isDragging ? "opacity-40" : "shadow-[0_3px_8px_rgba(30,39,64,.16)]"}`}
    >
      {/* The strip of tape that holds the card on the board. */}
      <span aria-hidden="true" className={`absolute -top-1.5 left-1/2 h-4 w-20 -translate-x-1/2 -rotate-2 opacity-90 ${tape[column]}`} />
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
          className={`field-sizing-content min-h-16 min-w-0 flex-1 resize-y rounded-[10px] ${fieldBorder} bg-paper p-2 text-[17px] ${plannerFocus}`}
          {...typedHelpOff}
        />
      </div>
      {card.ai && aiLabel ? <AiHelperLabel label={aiLabel} /> : null}
      <div className="flex flex-wrap lg:gap-1">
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
