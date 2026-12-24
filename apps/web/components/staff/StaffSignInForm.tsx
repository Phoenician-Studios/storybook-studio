"use client";

import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { Field, FormError, PrimaryButton } from "../account/fields";
import { Turnstile } from "../account/Turnstile";
import { postStaff } from "./staffAuthApi";
import { Button } from "@/components/ui/Button";

// Staff sign-in (SS-171): email, password and Turnstile, then a code from the
// authenticator app (or a one-time recovery code). The password alone never
// signs in: the server answers it with a second-factor challenge only.

export function StaffSignInForm({ siteKey }: { readonly siteKey: string }) {
  const router = useRouter();
  const [step, setStep] = useState<"password" | "code">("password");
  const [useRecovery, setUseRecovery] = useState(false);
  const [token, setToken] = useState<string | null>(null);
  const [resetKey, setResetKey] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onPassword(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!token) {
      setError("Please complete the security check.");
      return;
    }
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setError(null);
    const result = await postStaff<{ twoFactorRedirect?: boolean }>(
      "/auth/sign-in/email",
      { email: String(form.get("email") ?? "").trim(), password: String(form.get("password") ?? "") },
      token,
    );
    setBusy(false);
    setResetKey((k) => k + 1);
    if (result.ok && result.data.twoFactorRedirect) {
      setStep("code");
      return;
    }
    setError(result.ok ? "Something went wrong. Please try again." : result.message);
  }

  async function onCode(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const code = String(new FormData(event.currentTarget).get("code") ?? "").trim();
    setBusy(true);
    setError(null);
    const result = await postStaff(useRecovery ? "/auth/two-factor/verify-backup-code" : "/auth/two-factor/verify-totp", { code });
    if (result.ok) {
      router.replace("/admin/review");
      router.refresh();
      return;
    }
    setBusy(false);
    if (result.code === "INVALID_TWO_FACTOR_COOKIE" || result.code === "TOO_MANY_ATTEMPTS_REQUEST_NEW_CODE") setStep("password");
    setError(result.message);
  }

  if (step === "code") {
    return (
      <form onSubmit={onCode} className="flex flex-col gap-5 rounded-card border-card border-line bg-white p-6">
        <h2 className="text-2xl font-semibold">{useRecovery ? "Recovery code" : "Code from your authenticator app"}</h2>
        {useRecovery ? (
          <Field id="code" name="code" label="Recovery code" data-error="Enter a recovery code." autoComplete="off" required maxLength={24} hint="Each recovery code works once." />
        ) : (
          <Field id="code" name="code" label="6-digit code" data-error="Enter the 6 digits from your app." inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" required maxLength={6} />
        )}
        <FormError message={error} />
        <div className="flex flex-wrap items-center justify-between gap-3">
          <Button type="button" variant="quiet" className="-ml-3" onClick={() => setUseRecovery((v) => !v)}>
            {useRecovery ? "Use the authenticator app" : "Use a recovery code"}
          </Button>
          <PrimaryButton disabled={busy}>{busy ? "Checking…" : "Sign in"}</PrimaryButton>
        </div>
      </form>
    );
  }

  return (
    <form onSubmit={onPassword} className="flex flex-col gap-5 rounded-card border-card border-line bg-white p-6">
      <h2 className="text-2xl font-semibold">Staff sign-in</h2>
      <Field id="email" name="email" type="email" label="Work email" autoComplete="username" required maxLength={254} />
      <Field id="password" name="password" type="password" label="Password" autoComplete="current-password" required maxLength={128} />
      <Turnstile siteKey={siteKey} action="staff-sign-in" onToken={setToken} resetKey={resetKey} />
      <FormError message={error} />
      <div className="flex justify-end">
        <PrimaryButton disabled={busy}>{busy ? "Checking…" : "Continue"}</PrimaryButton>
      </div>
    </form>
  );
}
