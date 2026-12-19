"use client";

import type { TrimId } from "@storybook-studio/book-layout";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef } from "react";
import { Flipbook } from "./Flipbook";
import type { FlipbookPageView } from "./flipbookTypes";

/** Refresh this long before the picture URLs expire. */
export const REFRESH_MARGIN_MS = 60_000;
/** At most one refresh this often after a picture fails to load. */
const ERROR_REFRESH_GAP_MS = 10_000;

/**
 * The flipbook on a page that loads it on the server (SS-94). Picture URLs
 * are signed and short-lived, so the page asks the server for fresh ones
 * (`router.refresh()`, which keeps the open page) shortly before they
 * expire, and again if a picture fails to load.
 */
export function RefreshingFlipbook({
  trim,
  pages,
  preflight,
  picturesExpireInMs,
  pageWidthPx,
  singlePageBelowPx,
  onShownPagesChange,
}: {
  trim: TrimId;
  pages: readonly FlipbookPageView[];
  preflight: boolean;
  picturesExpireInMs: number | null;
  /** Passed to the flipbook (the web flipbook viewer, SS-102, shows bigger pages, one at a time on a phone). */
  pageWidthPx?: number;
  singlePageBelowPx?: number;
  onShownPagesChange?: (numbers: readonly number[]) => void;
}) {
  const router = useRouter();
  const lastErrorRefresh = useRef(0);

  useEffect(() => {
    if (picturesExpireInMs === null) return;
    const timer = setTimeout(() => router.refresh(), Math.max(0, picturesExpireInMs - REFRESH_MARGIN_MS));
    return () => clearTimeout(timer);
    // `pages` changes with every refresh: each new set of URLs sets a new timer.
  }, [picturesExpireInMs, pages, router]);

  const onPictureError = useCallback(() => {
    const now = Date.now();
    if (now - lastErrorRefresh.current < ERROR_REFRESH_GAP_MS) return;
    lastErrorRefresh.current = now;
    router.refresh();
  }, [router]);

  return (
    <Flipbook
      trim={trim}
      pages={pages}
      preflight={preflight}
      onPictureError={onPictureError}
      {...(pageWidthPx === undefined ? {} : { pageWidthPx })}
      {...(singlePageBelowPx === undefined ? {} : { singlePageBelowPx })}
      {...(onShownPagesChange === undefined ? {} : { onShownPagesChange })}
    />
  );
}
