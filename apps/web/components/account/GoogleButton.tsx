"use client";

import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { startGoogleSignIn } from "./authApi";

// "Continue with Google" for parents (SS-213), on sign-in and sign-up. It
// shares the form's Turnstile token. Google's mark is our own static file:
// nothing is loaded from Google, and the parent leaves for Google's own page.

interface GoogleButtonProps {
  /** The form's Turnstile token, or null until the check has passed. */
  readonly token: string | null;
  readonly onError: (message: string) => void;
  /** The token was used and refused: ask Turnstile for a new one. */
  readonly onTokenSpent: () => void;
}

export function GoogleButton({ token, onError, onTokenSpent }: GoogleButtonProps) {
  const [busy, setBusy] = useState(false);

  async function onClick() {
    if (!token) {
      onError("Please complete the security check.");
      return;
    }
    setBusy(true);
    const result = await startGoogleSignIn(token);
    if (result.ok) {
      window.location.assign(result.url);
      return;
    }
    setBusy(false);
    onTokenSpent();
    onError(result.message);
  }

  return (
    <div className="flex flex-col gap-4 border-t border-line pt-5">
      <Button type="button" variant="secondary" className="w-full" disabled={busy} onClick={onClick}>
        {/* eslint-disable-next-line @next/next/no-img-element -- a small static SVG of ours, nothing to optimize */}
        <img src="/brand/google-mark.svg" alt="" width={18} height={18} />
        Continue with Google
      </Button>
    </div>
  );
}
