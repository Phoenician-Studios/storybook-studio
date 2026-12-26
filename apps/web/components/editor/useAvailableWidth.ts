import { useLayoutEffect, useState } from "react";

/**
 * The width an element has, in px, kept up to date as the window or its column
 * changes. Null until it is measured, and where nothing is laid out (tests).
 * Give the element a width that doesn't depend on what is in it.
 */
export function useAvailableWidth(): readonly [(element: HTMLElement | null) => void, number | null] {
  const [element, setElement] = useState<HTMLElement | null>(null);
  const [width, setWidth] = useState<number | null>(null);
  useLayoutEffect(() => {
    if (!element || typeof ResizeObserver === "undefined") return;
    const measure = () => {
      if (element.clientWidth > 0) setWidth(element.clientWidth);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [element]);
  return [setElement, width];
}
