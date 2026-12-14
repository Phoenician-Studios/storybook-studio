"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

// Ends the parent's session (SS-60) and returns to sign-in.
export function SignOutButton() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  async function signOut() {
    setBusy(true);
    await fetch("/api/auth/sign-out", { method: "POST", credentials: "same-origin" }).catch(() => undefined);
    router.replace("/sign-in");
    router.refresh();
  }
  return (
    <button
      type="button"
      onClick={signOut}
      disabled={busy}
      className="min-h-12 rounded-2xl border-2 border-ink bg-white px-4 font-bold text-ink focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-marigold disabled:opacity-60"
    >
      {busy ? "Signing out…" : "Sign out"}
    </button>
  );
}
