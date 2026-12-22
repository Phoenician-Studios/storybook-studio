"use client";

import { useSyncExternalStore } from "react";

const never = () => () => undefined;
const options = { dateStyle: "medium", timeStyle: "short" } as const;

/** A date and time in the reader's own time zone. The server doesn't know it, so until the page's script runs it shows UTC and says so. */
export function LocalTime({ iso }: { readonly iso: string }) {
  const inBrowser = useSyncExternalStore(
    never,
    () => true,
    () => false,
  );
  const value = new Date(iso);
  return <time dateTime={iso}>{inBrowser ? value.toLocaleString("en-US", options) : `${value.toLocaleString("en-US", { ...options, timeZone: "UTC" })} UTC`}</time>;
}
