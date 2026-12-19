"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button } from "@/components/ui/Button";

// Ends the staff session (SS-171) and returns to staff sign-in, once the
// server confirms the session is gone.
export function StaffSignOutButton() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  async function signOut() {
    setBusy(true);
    setFailed(false);
    const ok = await fetch("/admin/api/auth/sign-out", { method: "POST", headers: { "content-type": "application/json" }, body: "{}", credentials: "same-origin" })
      .then((response) => response.ok)
      .catch(() => false);
    if (!ok) {
      setBusy(false);
      setFailed(true);
      return;
    }
    router.replace("/admin/sign-in");
    router.refresh();
  }

  return (
    <div className="flex flex-col gap-2">
      <Button type="button" variant="secondary" onClick={signOut} disabled={busy} className="self-start">
        {busy ? "Signing out…" : "Sign out"}
      </Button>
      <p role="alert" aria-live="assertive" className="min-h-6 font-strong text-error">
        {failed ? "We couldn’t sign you out. Check your connection and try again." : ""}
      </p>
    </div>
  );
}
