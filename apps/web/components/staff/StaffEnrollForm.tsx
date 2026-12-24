"use client";

import { useEffect, useState, type FormEvent } from "react";
import { Field, FormError, PrimaryButton } from "../account/fields";
import { postStaff } from "./staffAuthApi";
import { ButtonLink } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { textLinkClass } from "@/components/ui/TextLink";

// Staff enrollment (SS-171). The one-time token is in the link's fragment
// (#...), which browsers never send to the server or put in logs; this page
// reads it and posts it. Step 1 shows the TOTP set-up; step 2 sets the
// password and proves the app works; then the recovery codes, shown once.

interface Setup {
  readonly handle: string;
  readonly totpUri: string;
  readonly setupKey: string;
}

export function StaffEnrollForm() {
  const [token, setToken] = useState<string | null>(null);
  const [setup, setSetup] = useState<Setup | null>(null);
  const [codes, setCodes] = useState<string[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const fromLink = window.location.hash.slice(1);
    // Drop the token from the address bar and history once read.
    window.history.replaceState(null, "", window.location.pathname);
    async function start(): Promise<void> {
      if (!fromLink) {
        setError("Open the enrollment link you were given.");
        return;
      }
      const result = await postStaff<Setup>("/enroll", { step: "start", token: fromLink });
      setToken(fromLink);
      if (result.ok) setSetup(result.data);
      else setError(result.message);
    }
    void start();
  }, []);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const password = String(form.get("password") ?? "");
    if (password !== String(form.get("confirm") ?? "")) {
      setError("The two passwords don't match.");
      return;
    }
    setBusy(true);
    setError(null);
    const result = await postStaff<{ recoveryCodes: string[] }>("/enroll", {
      step: "complete",
      token,
      password,
      code: String(form.get("code") ?? "").trim(),
    });
    setBusy(false);
    if (result.ok) setCodes(result.data.recoveryCodes);
    else setError(result.message);
  }

  if (codes) {
    return (
      <Card aria-labelledby="codes-heading" gap={4}>
        <h2 id="codes-heading" className="text-2xl font-semibold">
          Save your recovery codes
        </h2>
        <p>Each code signs you in once if you lose your authenticator app. They are shown only now: store them in your password manager.</p>
        <ul className="grid grid-cols-1 gap-2 font-mono text-[17px] sm:grid-cols-2">
          {codes.map((code) => (
            <li key={code}>{code}</li>
          ))}
        </ul>
        <ButtonLink href="/admin/sign-in" className="self-start">
          I&apos;ve saved them: sign in
        </ButtonLink>
      </Card>
    );
  }

  if (!setup) {
    return <FormError message={error} />;
  }

  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-5 rounded-card border-card border-line bg-white p-6">
      <h2 className="text-2xl font-semibold">Set up {setup.handle}</h2>
      <ol className="flex list-decimal flex-col gap-2 pl-5">
        <li>
          Add this account to your authenticator app: on a phone,{" "}
          <a href={setup.totpUri} className={`${textLinkClass} underline`}>
            open it in the app
          </a>
          , or type this setup key:
          <code className="mt-1 block break-all rounded-card bg-paper p-2 text-[15px]">{setup.setupKey}</code>
        </li>
        <li>Choose a password of 15 characters or more, and enter the 6-digit code the app shows.</li>
      </ol>
      <Field id="password" name="password" type="password" label="New password" autoComplete="new-password" required minLength={15} maxLength={128} />
      <Field id="confirm" name="confirm" type="password" data-error="Type the new password again." data-match="password" data-match-error="The two passwords don't match." label="New password again" autoComplete="new-password" required minLength={15} maxLength={128} />
      <Field id="code" name="code" label="6-digit code" data-error="Enter the 6 digits from your app." inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" required maxLength={6} />
      <FormError message={error} />
      <div className="flex justify-end">
        <PrimaryButton disabled={busy}>{busy ? "Setting up…" : "Finish set-up"}</PrimaryButton>
      </div>
    </form>
  );
}
