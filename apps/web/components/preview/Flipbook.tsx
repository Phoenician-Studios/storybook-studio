"use client";

import { BLEED_IN, trimSizes, type TrimId } from "@storybook-studio/book-layout";
import { useEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent, type ReactNode } from "react";
import type { FlipbookPageView } from "./flipbookTypes";
import { FlipbookPage } from "./FlipbookPage";
import { openings, singles } from "./openings";

/** How long a page turn takes. */
export const TURN_MS = 600;

type Turn = { readonly direction: "next" | "previous"; readonly to: number };

/**
 * The flipbook preview (SS-94): the book's printed pages, in print order, as
 * an open book, one opening at a time (page 1 alone on the right). Read-only:
 * it shows the pages and never changes them, so the web flipbook viewer
 * (SS-102) can reuse it. Pages turn with a CSS 3D page turn, or at once when
 * the device asks for reduced motion. Arrow keys, Home and End move through
 * the book; Previous and Next are 52 px buttons. `preflight` shows the trim
 * line, the bleed and the safe area; they are hidden otherwise.
 *
 * With `singlePageBelowPx` (the web flipbook viewer, SS-102), a space
 * narrower than that shows one page at a time, so a phone gets a page big
 * enough to read; each page keeps its own side of the book, and pages change
 * at once (no 3D turn). `onShownPagesChange` tells the viewer which pages
 * are open.
 */
export function Flipbook({
  trim,
  pages,
  preflight = false,
  pageWidthPx = 290,
  singlePageBelowPx,
  onPictureError,
  onShownPagesChange,
}: {
  trim: TrimId;
  /** Every printed page, in print order and numbered from 1. */
  pages: readonly FlipbookPageView[];
  preflight?: boolean;
  /** The widest one page may be at its trim, in CSS pixels. Narrower screens scale the book down to fit. */
  pageWidthPx?: number;
  /** Show one page at a time when the book has less room than this, in CSS pixels. Never in preflight mode. */
  singlePageBelowPx?: number;
  /** A picture failed to load, for example because its signed URL expired. */
  onPictureError?: () => void;
  /** The page numbers now open (one or two), whenever they change. */
  onShownPagesChange?: (numbers: readonly number[]) => void;
}) {
  const frame = useRef<HTMLDivElement | null>(null);
  const available = useAvailableWidth(frame);
  const single = !preflight && singlePageBelowPx !== undefined && available !== null && available < singlePageBelowPx;
  const spreads = single ? singles(pages.length) : openings(pages.length);
  // The reader's place is a page number, so it survives a change between one page and two (a phone turned on its side).
  const [place, setPlace] = useState(1);
  const opening = Math.max(0, spreads.findIndex(([l, r]) => l === place || r === place));
  const [turn, setTurn] = useState<Turn | null>(null);
  const reducedMotion = usePrefersReducedMotion();
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);

  // The pages side by side (plus the outside bleed in preflight mode) must fit the space the book has.
  const pagesWidthIn = (single ? 1 : 2) * (trimSizes[trim].widthIn + (preflight ? BLEED_IN : 0));
  const pxPerIn = Math.min(pageWidthPx / trimSizes[trim].widthIn, available === null ? Infinity : available / pagesWidthIn);
  const byNumber = (n: number | null) => (n === null ? null : (pages[n - 1] ?? null));
  const last = spreads.length - 1;

  const go = (to: number) => {
    if (turn !== null || to === opening || to < 0 || to > last) return;
    const [toLeft, toRight] = spreads[to] ?? [null, null];
    const toPlace = toLeft ?? toRight ?? 1;
    if (reducedMotion || single || Math.abs(to - opening) !== 1) {
      setPlace(toPlace);
      return;
    }
    setTurn({ direction: to > opening ? "next" : "previous", to });
    timer.current = setTimeout(() => {
      setPlace(toPlace);
      setTurn(null);
      timer.current = null;
    }, TURN_MS);
  };

  const [shownLeft, shownRight] = spreads[opening] ?? [null, null];
  const shownKey = [shownLeft, shownRight].filter((n) => n !== null).join(",");
  useEffect(() => {
    onShownPagesChange?.(shownKey === "" ? [] : shownKey.split(",").map(Number));
  }, [shownKey, onShownPagesChange]);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const to = { ArrowRight: opening + 1, ArrowLeft: opening - 1, Home: 0, End: last }[event.key];
    if (to === undefined) return;
    event.preventDefault();
    go(to);
  };

  if (spreads.length === 0) return null;
  const [left, right] = spreads[opening] ?? [null, null];
  const target = turn ? (spreads[turn.to] ?? [null, null]) : null;
  // While a page turns, the pages under it already show the opening it turns to.
  const underLeft = turn?.direction === "previous" && target ? target[0] : left;
  const underRight = turn?.direction === "next" && target ? target[1] : right;

  const slot = (n: number | null, side: "left" | "right") => {
    const page = byNumber(n);
    return page ? <FlipbookPage trim={trim} page={page} side={side} pxPerIn={pxPerIn} preflight={preflight} onPictureError={onPictureError} /> : null;
  };
  const size = pageSize(trim, pxPerIn, preflight);
  const shown = [left, right].filter((n): n is number => n !== null);
  const status = shown.length === 2 ? `Pages ${shown[0]}–${shown[1]} of ${pages.length}` : `Page ${shown[0]} of ${pages.length}`;

  let leaf: ReactNode = null;
  if (turn && target) {
    const next = turn.direction === "next";
    leaf = (
      <div
        data-testid="turning-page"
        aria-hidden="true"
        className="absolute top-0"
        style={{
          left: next ? size.width : 0,
          width: size.width,
          height: size.height,
          transformStyle: "preserve-3d",
          transformOrigin: next ? "left center" : "right center",
          animation: `${next ? "flipbook-turn-next" : "flipbook-turn-previous"} ${TURN_MS}ms ease-in-out forwards`,
        }}
      >
        <div className="absolute inset-0" style={{ backfaceVisibility: "hidden" }}>
          {slot(next ? right : left, next ? "right" : "left")}
        </div>
        <div className="absolute inset-0" style={{ backfaceVisibility: "hidden", transform: "rotateY(180deg)" }}>
          {slot(next ? target[0] : target[1], next ? "left" : "right")}
        </div>
      </div>
    );
  }

  return (
    <div ref={frame} className="flex w-full flex-col items-center gap-4">
      <div
        role="region"
        aria-roledescription="flipbook"
        aria-label="Flipbook. Use the arrow keys to turn the pages."
        tabIndex={0}
        onKeyDown={onKeyDown}
        className="rounded-md outline-none focus-visible:ring-4 focus-visible:ring-teal"
      >
        <div className="relative flex" style={{ perspective: 4 * size.width + 400 }}>
          {single ? (
            <div style={{ width: size.width, height: size.height }}>{underLeft !== null ? slot(underLeft, "left") : slot(underRight, "right")}</div>
          ) : (
            <>
              <div style={{ width: size.width, height: size.height }} className={underLeft !== null ? "shadow-[inset_-16px_0_18px_-14px_rgba(0,0,0,.25)]" : ""}>
                {slot(underLeft, "left")}
              </div>
              <div style={{ width: size.width, height: size.height }}>{slot(underRight, "right")}</div>
            </>
          )}
          {leaf}
        </div>
      </div>
      <div className="flex items-center gap-4">
        <button
          type="button"
          aria-label={single ? "Previous page" : "Previous pages"}
          onClick={() => go(opening - 1)}
          disabled={opening === 0}
          className="grid h-[52px] w-[52px] place-items-center rounded-full bg-white disabled:opacity-40"
        >
          <Chevron direction="left" />
        </button>
        <span role="status" aria-live="polite" className="font-bold">
          {status}
        </span>
        <button
          type="button"
          aria-label={single ? "Next page" : "Next pages"}
          onClick={() => go(opening + 1)}
          disabled={opening === last}
          className="grid h-[52px] w-[52px] place-items-center rounded-full bg-white disabled:opacity-40"
        >
          <Chevron direction="right" />
        </button>
      </div>
    </div>
  );
}

/** One page's size on screen: the trim, plus the outside bleed in preflight mode. */
function pageSize(trim: TrimId, pxPerIn: number, preflight: boolean) {
  const { widthIn, heightIn } = trimSizes[trim];
  const bleed = preflight ? BLEED_IN : 0;
  return { width: (widthIn + bleed) * pxPerIn, height: (heightIn + 2 * bleed) * pxPerIn };
}

function Chevron({ direction }: { direction: "left" | "right" }) {
  return (
    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true">
      <path d={direction === "left" ? "M15 5l-7 7 7 7" : "M9 5l7 7-7 7"} />
    </svg>
  );
}

/** The width the book may use, from its container; null until measured (or without ResizeObserver). */
function useAvailableWidth(ref: { readonly current: HTMLElement | null }): number | null {
  const [width, setWidth] = useState<number | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setWidth(entry.contentRect.width);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref]);
  return width;
}

const reducedMotionQuery = "(prefers-reduced-motion: reduce)";

/** True when the device asks for reduced motion, or can't say (no animation is the safe choice). */
function usePrefersReducedMotion(): boolean {
  return useSyncExternalStore(
    (onChange) => {
      if (typeof window === "undefined" || typeof window.matchMedia !== "function") return () => {};
      const query = window.matchMedia(reducedMotionQuery);
      query.addEventListener("change", onChange);
      return () => query.removeEventListener("change", onChange);
    },
    () => typeof window.matchMedia !== "function" || window.matchMedia(reducedMotionQuery).matches,
    () => true,
  );
}
