"use client";

import Script from "next/script";
import { useCallback, useEffect, useRef } from "react";

// Cloudflare Turnstile (SS-60): bot protection on parent sign-up and sign-in
// (product plan §7) and staff sign-in (SS-171). Those screens only, never in
// the root layout or a child-facing group. Turnstile sets no cookies and shows no ads; its token
// is checked on the server by Better Auth's captcha plugin.

interface TurnstileApi {
  render(container: HTMLElement, options: Record<string, unknown>): string;
  reset(widgetId: string): void;
  remove(widgetId: string): void;
}

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

const scriptUrl = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";

export interface TurnstileProps {
  readonly siteKey: string;
  /** "sign-up" or "sign-in": tells Cloudflare which form the token is for. */
  readonly action: string;
  /** Called with a fresh token, or null when it expires or fails. */
  readonly onToken: (token: string | null) => void;
  /** Change this number to get a new token (tokens work once). */
  readonly resetKey: number;
}

export function Turnstile({ siteKey, action, onToken, resetKey }: TurnstileProps) {
  const container = useRef<HTMLDivElement>(null);
  const widgetId = useRef<string | null>(null);
  const tokenCallback = useRef(onToken);
  useEffect(() => {
    tokenCallback.current = onToken;
  }, [onToken]);

  const render = useCallback(() => {
    if (!container.current || !window.turnstile || widgetId.current) return;
    widgetId.current = window.turnstile.render(container.current, {
      sitekey: siteKey,
      action,
      theme: "light",
      callback: (token: string) => tokenCallback.current(token),
      "expired-callback": () => tokenCallback.current(null),
      "error-callback": () => tokenCallback.current(null),
    });
  }, [siteKey, action]);

  useEffect(() => {
    render();
    return () => {
      if (widgetId.current && window.turnstile) window.turnstile.remove(widgetId.current);
      widgetId.current = null;
    };
  }, [render]);

  useEffect(() => {
    if (resetKey > 0 && widgetId.current && window.turnstile) {
      tokenCallback.current(null);
      window.turnstile.reset(widgetId.current);
    }
  }, [resetKey]);

  return (
    <>
      <Script src={scriptUrl} strategy="afterInteractive" onLoad={render} />
      <div ref={container} className="min-h-[65px]" />
    </>
  );
}
