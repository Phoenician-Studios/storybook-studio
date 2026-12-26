"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState, type ComponentProps, type MouseEvent } from "react";
import { hasPendingSaves } from "@/lib/editor/pendingSaves";
import { saveBeforeLeaving } from "@/lib/editor/saveBeforeLeaving";

type Props = Omit<ComponentProps<typeof Link>, "href" | "onClick"> & { readonly href: string };

/**
 * A menu link that lets the last save land before it leaves (SS-217, SS-243),
 * so the next screen shows the newest words, plan or title. A slow or failed
 * save never holds anyone here: the screen sends its unsaved work again as it
 * closes. On a screen that saves nothing it is a plain link.
 */
export function SaveFirstLink({ href, className = "", ...link }: Props) {
  const router = useRouter();
  const leaving = useRef(false);
  const [busy, setBusy] = useState(false);

  async function leave(event: MouseEvent<HTMLAnchorElement>) {
    // Opening it in a new tab leaves this page, and its autosave, as they are.
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    if (!leaving.current && !hasPendingSaves()) return;
    event.preventDefault();
    if (leaving.current) return;
    leaving.current = true;
    setBusy(true);
    await saveBeforeLeaving();
    leaving.current = false;
    setBusy(false);
    router.push(href);
  }

  return <Link href={href} onClick={(event) => void leave(event)} aria-busy={busy || undefined} className={`${className} aria-busy:opacity-60`} {...link} />;
}
