"use client";

import { useState, type FormEvent } from "react";
import { postAuth } from "./authApi";
import { GoogleButton } from "./GoogleButton";
import { Field, FormError, PrimaryButton } from "./fields";
import { Turnstile } from "./Turnstile";
import { Card } from "@/components/ui/Card";
import { TextLink } from "@/components/ui/TextLink";

// Parent sign-up (SS-60). Asks only for the parent's own name, email and a
// password: no child fields here (acceptance criterion). The account is
// unusable until the email is confirmed from the link we send.

export function SignUpForm({ siteKey, google }: { readonly siteKey: string; readonly google: boolean }) {
  const [token, setToken] = useState<string | null>(null);
  const [resetKey, setResetKey] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [sentTo, setSentTo] = useState<string | null>(null);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!token) {
      setError("Please complete the security check.");
      return;
    }
    const form = new FormData(event.currentTarget);
    const email = String(form.get("email") ?? "").trim();
    setBusy(true);
    setError(null);
    const result = await postAuth(
      "/sign-up/email",
      { name: String(form.get("name") ?? "").trim(), email, password: String(form.get("password") ?? ""), callbackURL: "/family" },
      token,
    );
    setBusy(false);
    setResetKey((k) => k + 1);
    if (result.ok) setSentTo(email);
    else setError(result.message);
  }

  if (sentTo) {
    return (
      <Card aria-labelledby="check-h">
        <h2 id="check-h" className="text-2xl font-semibold">
          Check your email
        </h2>
        <p className="leading-relaxed text-ink-muted">
          If <strong className="text-ink">{sentTo}</strong> is new to us, we’ve sent a link to confirm it. Open it to finish setting up your
          account. The link works once and expires in 1 hour.
        </p>
        <p className="text-sm text-ink-muted">
          Didn’t get it? <TextLink href="/sign-in" className="underline">Sign in</TextLink> and we’ll send a fresh link.
        </p>
      </Card>
    );
  }

  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-5 rounded-card border-card border-line bg-white p-6">
      <div className="flex flex-col gap-1.5">
        <h2 className="text-2xl font-semibold">1 · Your parent account</h2>
        <p className="leading-relaxed text-ink-muted">
          You’re the account owner: you give consent, approve anything your child wants to share or print, and you’re the only one who pays.
        </p>
      </div>
      <Field id="name" name="name" label="Your name" data-error="Enter your name." autoComplete="name" required maxLength={100} />
      <Field id="email" name="email" type="email" label="Your email" autoComplete="email" required maxLength={254} />
      <Field
        id="password"
        name="password"
        type="password"
        label="Password"
        hint="At least 12 characters. A short phrase is easy to remember."
        autoComplete="new-password"
        required
        minLength={12}
        maxLength={128}
      />
      <Turnstile siteKey={siteKey} action="sign-up" onToken={setToken} resetKey={resetKey} />
      <FormError message={error} />
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-ink-muted">
          Already have an account? <TextLink href="/sign-in" className="underline">Sign in</TextLink>
        </p>
        <PrimaryButton disabled={busy}>{busy ? "Creating your account…" : "Create my account"}</PrimaryButton>
      </div>
      {google ? <GoogleButton token={token} onError={setError} onTokenSpent={() => setResetKey((k) => k + 1)} /> : null}
    </form>
  );
}
