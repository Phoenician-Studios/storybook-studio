"use client";

import { useRouter } from "next/navigation";
import { useState, type ReactNode } from "react";

// Ends the parent's session (SS-60) and returns to sign-in. Leaves only once
// the server confirms the session is gone; otherwise says so and lets the
// parent try again, so a shared device isn't left signed in by mistake.
export function SignOutButton({
  label = "Sign out",
  busyLabel = "Signing out…",
  className = "min-h-control self-start rounded-control border-card border-ink bg-white px-4 font-strong text-ink",
  icon = null,
}: {
  readonly label?: string;
  readonly busyLabel?: string;
  readonly className?: string;
  readonly icon?: ReactNode;
} = {}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  async function signOut() {
    setBusy(true);
    setFailed(false);
    const ok = await fetch("/api/auth/sign-out", { method: "POST", credentials: "same-origin" })
      .then((response) => response.ok)
      .catch(() => false);
    if (!ok) {
      setBusy(false);
      setFailed(true);
      return;
    }
    router.replace("/sign-in");
    router.refresh();
  }

  return (
    <div className="flex flex-col gap-2">
      <button
        type="button"
        onClick={signOut}
        disabled={busy}
        className={`${className} focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-focus disabled:opacity-60`}
      >
        {icon}
        {busy ? busyLabel : label}
      </button>
      <p role="alert" aria-live="assertive" className="min-h-6 font-strong text-error">
        {failed ? "We couldn’t sign you out. Check your connection and try again." : ""}
      </p>
    </div>
  );
}
