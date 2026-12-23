"use client";

import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { postAuth } from "./authApi";
import { GoogleButton } from "./GoogleButton";
import { Field, FormError, PrimaryButton } from "./fields";
import { Turnstile } from "./Turnstile";
import { TextLink } from "@/components/ui/TextLink";

// Parent sign-in (SS-60). An unconfirmed email is refused on the server, and
// a fresh confirmation link is sent.

interface SignInFormProps {
  readonly siteKey: string;
  /** This environment offers "Continue with Google" (SS-213). */
  readonly google: boolean;
  /** Why the last Google sign-in failed, already in plain words. */
  readonly initialError: string | null;
}

export function SignInForm({ siteKey, google, initialError }: SignInFormProps) {
  const router = useRouter();
  const [token, setToken] = useState<string | null>(null);
  const [resetKey, setResetKey] = useState(0);
  const [error, setError] = useState<string | null>(initialError);
  const [busy, setBusy] = useState(false);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!token) {
      setError("Please complete the security check.");
      return;
    }
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setError(null);
    const result = await postAuth(
      "/sign-in/email",
      { email: String(form.get("email") ?? "").trim(), password: String(form.get("password") ?? ""), callbackURL: "/family" },
      token,
    );
    if (result.ok) {
      router.replace("/family");
      router.refresh();
      return;
    }
    setBusy(false);
    setResetKey((k) => k + 1);
    setError(result.message);
  }

  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-5 rounded-card border-card border-line bg-white p-6">
      <h2 className="text-2xl font-semibold">Sign in</h2>
      <Field id="email" name="email" type="email" label="Your email" autoComplete="email" required maxLength={254} />
      <Field id="password" name="password" type="password" label="Password" autoComplete="current-password" required maxLength={128} />
      <Turnstile siteKey={siteKey} action="sign-in" onToken={setToken} resetKey={resetKey} />
      <FormError message={error} />
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-ink-muted">
          New here? <TextLink href="/sign-up" className="underline">Set up your family</TextLink>
        </p>
        <PrimaryButton disabled={busy}>{busy ? "Signing in…" : "Sign in"}</PrimaryButton>
      </div>
      {google ? <GoogleButton token={token} onError={setError} onTokenSpent={() => setResetKey((k) => k + 1)} /> : null}
    </form>
  );
}
