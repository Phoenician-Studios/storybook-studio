"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { Turnstile } from "@/components/account/Turnstile";
import { Button } from "@/components/ui/Button";
import { joinWaitlistAction } from "@/lib/waitlist/actions";
import { noteActionError } from "@/lib/outdatedPage";
import { AlertIcon } from "./icons";
import { eyebrowClass, marketingLinkClass, stateCardClass } from "./MarketingShell";

// The parent-only waitlist form (SS-45, design B, the "Waitlist states"
// board). It asks for a grown-up's email address and the adult box, and
// nothing else: no name, and nothing about a child. Double opt-in: after a
// submit the card says "check your email", for every address alike, so the
// form never shows whether an address is already on the list.
//
// Accessibility: tab order is email, adult box, the security check, the
// button, the privacy notice. On a failed submit focus moves to the error
// summary, whose lines link to the fields; fields carry aria-invalid and
// point at their message; errors use an icon, words and a thicker border,
// never colour alone. "Check your email" is a status and takes focus.

type FieldName = "email" | "adult";

const messages: Readonly<Record<FieldName, { readonly summary: string; readonly field: string }>> = {
  email: { summary: "Enter your email address", field: "Enter an email address like name@example.com." },
  adult: { summary: "Confirm you’re an adult", field: "Tick the box to confirm. The waitlist is for adults only." },
};

const emailShape = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function ErrorMessage({ id, children }: { readonly id?: string; readonly children: string }) {
  return (
    <span id={id} className="flex items-start gap-1.5 text-sm leading-snug font-strong text-error">
      <AlertIcon className="mt-px flex-none" />
      {children}
    </span>
  );
}

interface WaitlistFormProps {
  readonly siteKey: string;
  /** How long the confirmation link works, from the published schedule. */
  readonly linkHours: number;
  /** Emails one address can get within the window, the first included. */
  readonly maxEmails: number;
}

export function WaitlistForm({ siteKey, linkHours, maxEmails }: WaitlistFormProps) {
  const [email, setEmail] = useState("");
  const [adult, setAdult] = useState(false);
  const [token, setToken] = useState<string | null>(null);
  const [resetKey, setResetKey] = useState(0);
  const [errors, setErrors] = useState<readonly FieldName[]>([]);
  const [problem, setProblem] = useState<string | null>(null);
  const [securityError, setSecurityError] = useState(false);
  const [busy, setBusy] = useState(false);
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [resent, setResent] = useState(false);
  const summary = useRef<HTMLDivElement>(null);
  const sentHeading = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    if (errors.length > 0) summary.current?.focus();
  }, [errors]);
  useEffect(() => {
    if (sentTo !== null) sentHeading.current?.focus();
  }, [sentTo]);

  /** Sends the form. True when the server accepted it. */
  async function send(address: string): Promise<boolean> {
    if (!token) {
      setSecurityError(true);
      return false;
    }
    setBusy(true);
    setProblem(null);
    setSecurityError(false);
    let result: Awaited<ReturnType<typeof joinWaitlistAction>>;
    try {
      result = await joinWaitlistAction({ email: address, adultAttested: true, turnstileToken: token });
    } catch (error) {
      noteActionError(error);
      result = { status: "try_later" };
    }
    setBusy(false);
    // A token works once: ask the widget for a new one whatever happened.
    setResetKey((k) => k + 1);
    if (result.status === "sent") return true;
    if (result.status === "invalid") setErrors(result.fields.map((f) => (f === "email" ? "email" : "adult")));
    else if (result.status === "security_check") setSecurityError(true);
    else if (result.status === "closed") setProblem("The waitlist isn’t open right now. Please come back later.");
    else setProblem("We couldn’t send the email just now. Please try again in a little while.");
    return false;
  }

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const address = email.trim();
    const found: FieldName[] = [];
    if (!emailShape.test(address) || address.length > 254) found.push("email");
    if (!adult) found.push("adult");
    setErrors(found);
    if (found.length > 0) return;
    if (await send(address)) {
      setResent(false);
      setSentTo(address);
    }
  }

  async function onResend() {
    if (sentTo === null) return;
    setResent(false);
    if (await send(sentTo)) setResent(true);
  }

  function useDifferentEmail() {
    setSentTo(null);
    setResent(false);
    setEmail("");
    setProblem(null);
    setSecurityError(false);
  }

  const securityMessage = securityError ? (
    <div role="alert">
      <ErrorMessage>We couldn’t finish the security check. Please try again.</ErrorMessage>
    </div>
  ) : null;

  if (sentTo !== null) {
    return (
      <div className={stateCardClass} data-testid="waitlist-sent">
        <div role="status" className="flex flex-col gap-5">
          <p className={eyebrowClass}>One more step</p>
          <h3 ref={sentHeading} tabIndex={-1} className="font-display text-[22px] leading-tight outline-none md:text-[26px]">
            Check your email to confirm
          </h3>
          <p>
            We’ve sent a link to <b className="font-strong break-all">{sentTo}</b>. Open it to join the waitlist. You’re not on the list until you do.
          </p>
          <p className="text-sm leading-snug text-ink-muted">The link works for {linkHours} hours. Can’t find the email? Look in your spam folder.</p>
          {resent ? (
            <p className="text-sm leading-snug font-strong">
              Sent again. One address can get up to {maxEmails} emails in 24 hours.
            </p>
          ) : null}
        </div>
        <div className="flex flex-col gap-1.5">
          <Turnstile siteKey={siteKey} action="waitlist" onToken={setToken} resetKey={resetKey} />
          {securityMessage}
        </div>
        {problem ? (
          <p role="alert" className="text-sm leading-snug font-strong text-error">
            {problem}
          </p>
        ) : null}
        <div className="flex flex-wrap items-center gap-3">
          <Button type="button" variant="secondary" onClick={onResend} disabled={busy} className="max-md:w-full">
            {busy ? "Sending…" : "Send the email again"}
          </Button>
          <Button type="button" variant="quiet" onClick={useDifferentEmail} className="underline max-md:w-full">
            Use a different email
          </Button>
        </div>
      </div>
    );
  }

  const emailInvalid = errors.includes("email");
  const adultInvalid = errors.includes("adult");
  return (
    <form onSubmit={onSubmit} noValidate className={stateCardClass} aria-label="Join the waitlist">
      {errors.length > 0 ? (
        <div ref={summary} tabIndex={-1} role="alert" className="flex gap-2.5 rounded-card border border-error bg-danger-soft px-4 py-3.5 text-[15px] leading-normal outline-none">
          <AlertIcon size={20} className="mt-px flex-none text-error" />
          <div className="flex flex-col gap-1">
            <b className="font-strong">{errors.length === 1 ? "Please fix one thing" : "Please fix two things"}</b>
            {errors.map((name) => (
              <a key={name} href={name === "email" ? "#waitlist-email" : "#waitlist-adult"} className="rounded-sm font-strong text-ink underline underline-offset-4 focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-focus">
                {messages[name].summary}
              </a>
            ))}
          </div>
        </div>
      ) : null}

      <div className="flex flex-col gap-1.5">
        <label htmlFor="waitlist-email" className="font-strong">
          Your email address
        </label>
        <span id="waitlist-email-hint" className="text-sm leading-snug text-ink-muted">
          Parents and guardians only. Please don’t enter a child’s email.
        </span>
        <input
          id="waitlist-email"
          name="email"
          type="email"
          autoComplete="email"
          inputMode="email"
          maxLength={254}
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          aria-invalid={emailInvalid || undefined}
          aria-describedby={emailInvalid ? "waitlist-email-hint waitlist-email-error" : "waitlist-email-hint"}
          className={`min-h-control w-full rounded-field bg-white px-3 text-base text-ink focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-focus ${emailInvalid ? "border-2 border-error" : "border-card border-field"}`}
        />
        {emailInvalid ? <ErrorMessage id="waitlist-email-error">{messages.email.field}</ErrorMessage> : null}
      </div>

      <div className="flex flex-col gap-1.5">
        <label className="flex min-h-control cursor-pointer items-start gap-3 py-2 leading-snug">
          <input
            id="waitlist-adult"
            name="adult"
            type="checkbox"
            checked={adult}
            onChange={(event) => setAdult(event.target.checked)}
            aria-invalid={adultInvalid || undefined}
            aria-describedby={adultInvalid ? "waitlist-adult-error" : undefined}
            className="m-0 size-6 flex-none accent-teal focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-focus"
          />
          <span>I’m 18 or older, and I’m a parent or legal guardian.</span>
        </label>
        {adultInvalid ? <ErrorMessage id="waitlist-adult-error">{messages.adult.field}</ErrorMessage> : null}
      </div>

      <div className="flex flex-col gap-1.5">
        <Turnstile siteKey={siteKey} action="waitlist" onToken={setToken} resetKey={resetKey} />
        {securityMessage}
        <noscript>
          <span className="text-sm text-ink-muted">This form needs JavaScript for its security check.</span>
        </noscript>
      </div>

      {problem ? (
        <p role="alert" className="text-sm leading-snug font-strong text-error">
          {problem}
        </p>
      ) : null}

      <div>
        <Button type="submit" disabled={busy} className="max-md:w-full">
          {busy ? "Sending…" : "Join the waitlist"}
        </Button>
      </div>
      <p className="text-sm leading-snug text-ink-muted">
        We’ll send one email to confirm your address. Our{" "}
        <a href="/privacy#waitlist" className={marketingLinkClass}>
          privacy notice
        </a>{" "}
        explains how we use it.
      </p>
    </form>
  );
}
