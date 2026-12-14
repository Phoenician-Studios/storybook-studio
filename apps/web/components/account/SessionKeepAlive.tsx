"use client";

import { useEffect } from "react";

// Keeps an active parent signed in (SS-60). Server Components can't set
// cookies, so the session is renewed through the auth route: GET
// /api/auth/get-session extends a session that is more than a day old and
// sends the refreshed HTTP-only cookie. Runs on load and every 6 hours while
// the page stays open. Sends nothing but the session cookie.

const sixHours = 6 * 60 * 60 * 1000;

function refresh() {
  void fetch("/api/auth/get-session", { credentials: "same-origin", cache: "no-store" }).catch(() => undefined);
}

export function SessionKeepAlive() {
  useEffect(() => {
    refresh();
    const timer = window.setInterval(refresh, sixHours);
    return () => window.clearInterval(timer);
  }, []);
  return null;
}
