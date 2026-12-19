import { getConsentStatus, getGrownUpPinStatus, listConsentHistory } from "@storybook-studio/db/access";
import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { isSeparateConsentPurpose, separateConsentToggles, type SeparateConsentPurpose } from "@storybook-studio/policy";
import { SeparateConsentToggles } from "@/components/consent/SeparateConsentToggles";
import { checkboxClass } from "@/components/consent/VerifyFields";
import { GrownUpPinGate } from "@/components/grownUp/GrownUpPinGate";
import { currentParent } from "@/lib/auth";
import { getBindings } from "@/lib/bindings";
import { revokeParentalConsentAction, setSeparateConsentAction } from "@/lib/consent/actions";
import { methodLabels } from "@/lib/consent/verifiers";

export const metadata: Metadata = { title: "Your consent" };

// Per request: it depends on the session and the family's consent.
export const dynamic = "force-dynamic";

// History labels: VPC, then one per toggle from the integral/separate-consent table.
const purposeLabels: Record<string, string> = {
  vpc: "Parental consent",
  ...Object.fromEntries(separateConsentToggles.map((toggle) => [toggle.purpose, toggle.title])),
};

const errors: Record<string, string> = {
  confirm: "Tick the box to confirm you want to withdraw consent.",
  failed: "We couldn’t withdraw your consent. Please try again.",
  pin: "Enter your grown-up PIN first.",
};

const toggleErrors: Record<string, string> = {
  failed: "We couldn’t save that change. Please try again.",
  invalid: "We couldn’t save that change. Please try again.",
  vpc: "Give parental consent first. These options unlock once you have.",
  pin: "Enter your grown-up PIN first.",
};

const date = (value: Date) => value.toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" });

// The family's consent record, the separate-consent toggles (SS-62,
// "Privacy and sharing" on the Settings mockup board) and the way to
// withdraw consent (SS-61). Read and changed through the policy layer, for
// the signed-in parent's own family.
export default async function ConsentSettingsPage({
  searchParams,
}: {
  readonly searchParams: Promise<{ error?: string; revoked?: string; saved?: string; toggleError?: string; pinError?: string }>;
}) {
  const parent = await currentParent();
  if (!parent) redirect("/sign-in");
  const { db } = await getBindings();
  const ctx = { db, actor: parent };
  const [status, history, pin] = await Promise.all([
    getConsentStatus(ctx, parent.familyId),
    listConsentHistory(ctx, parent.familyId),
    getGrownUpPinStatus(ctx, parent.familyId),
  ]);
  const { error, revoked, saved, toggleError, pinError } = await searchParams;
  const toggleMessage = toggleError ? (toggleErrors[toggleError] ?? null) : null;
  const granted = new Set<SeparateConsentPurpose>(status.granted.filter(isSeparateConsentPurpose));
  const message = error ? (errors[error] ?? null) : null;

  return (
    <main className="mx-auto flex max-w-3xl flex-col gap-6 px-4 py-8 text-ink sm:px-8">
      <div className="flex flex-col gap-1.5">
        <Link href="/family" className="self-start font-strong text-teal">
          Back to your family
        </Link>
        <h1 className="text-[32px] font-semibold">Your consent</h1>
      </div>

      {revoked ? (
        <p role="status" className="rounded-card border border-line bg-white p-4 leading-relaxed">
          Consent withdrawn. We’ve stopped collecting and using your child’s information, and we’ll delete all of it in 30
          days. Until then you can see it, download it or delete it, and giving consent again cancels the deletion.
        </p>
      ) : null}

      <section aria-labelledby="current-h" className="flex flex-col gap-3 rounded-card border border-line bg-white p-6">
        <h2 id="current-h" className="text-[22px] font-semibold">
          Parental consent
        </h2>
        {status.vpc ? (
          <dl className="grid grid-cols-[max-content_1fr] gap-x-6 gap-y-2">
            <dt className="font-strong">Status</dt>
            <dd>Given</dd>
            <dt className="font-strong">How you were verified</dt>
            <dd>{methodLabels[status.vpc.method]}</dd>
            <dt className="font-strong">When</dt>
            <dd>{date(status.vpc.recordedAt)}</dd>
            <dt className="font-strong">Notice you agreed to</dt>
            <dd>{status.vpc.noticeVersion}</dd>
          </dl>
        ) : (
          <div className="flex flex-col gap-2">
            <p className="leading-relaxed text-ink-muted">Not given. Your child’s space stays closed until you give consent.</p>
            {status.pendingDeletion ? (
              <p className="font-strong">
                Your children’s information will be deleted on{" "}
                {status.pendingDeletion.toLocaleDateString("en-US", { dateStyle: "long" })}. Give consent again before then
                to keep it.{" "}
                <Link href="/settings/privacy" className="text-teal">
                  See or download it
                </Link>
              </p>
            ) : null}
            <Link href="/consent" className="self-start font-strong text-teal">
              Read the notice and give consent
            </Link>
          </div>
        )}
      </section>

      {!pin.unlocked ? (
        <GrownUpPinGate status={pin} next="/settings/consent" purpose="change your consent choices" error={pinError} />
      ) : null}

      <section id="privacy" aria-labelledby="privacy-h" className="flex flex-col gap-1 rounded-card border border-line bg-white p-6">
        <h2 id="privacy-h" className="text-[22px] font-semibold">
          Privacy and sharing
        </h2>
        <p className="mb-2 leading-relaxed text-ink-muted">
          Each of these goes beyond what we need to make and print your books, so each one stays off until you turn it on.
          You can turn any of them off at any time, and it stops straight away. Printing and shipping your books don’t
          need a switch.
        </p>
        {!status.vpc ? (
          <p className="mb-2 font-strong">These unlock once you’ve given parental consent.</p>
        ) : null}
        <p role="status" aria-live="polite" className="min-h-6 font-strong text-success">
          {saved && !toggleMessage ? "Saved." : ""}
        </p>
        <p role="alert" aria-live="assertive" className="font-strong text-error empty:hidden">
          {toggleMessage ?? ""}
        </p>
        <SeparateConsentToggles
          granted={granted}
          vpcGiven={status.vpc !== null}
          locked={!pin.unlocked}
          action={setSeparateConsentAction}
        />
      </section>

      {status.vpc ? (
        <section aria-labelledby="revoke-h" className="flex flex-col gap-3 rounded-card border-card border-line bg-white p-6">
          <h2 id="revoke-h" className="text-[22px] font-semibold text-[#8C1D18]">
            Withdraw consent
          </h2>
          <p className="leading-relaxed text-ink-muted">
            Your children won’t be able to sign in or make anything, and we stop collecting and using their information
            straight away. Everything under Privacy and sharing is turned off too. 30 days later we delete all of their
            information, including their books and drawings. Until then you can see, download or delete it, and giving
            consent again cancels the deletion. We’ll email you on day 1 and day 23.
          </p>
{pin.unlocked ? (
                      <form action={revokeParentalConsentAction} className="flex flex-col gap-3">
              <label className="flex min-h-control items-start gap-3 font-strong">
                <input type="checkbox" name="confirmRevoke" value="yes" required className={checkboxClass} />
                I want to withdraw my consent
              </label>
              <p role="alert" aria-live="assertive" className="min-h-6 font-strong text-error">
                {message ?? ""}
              </p>
              <button
                type="submit"
                className="min-h-control self-start rounded-control bg-[#B3261E] px-5 font-strong text-white focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-focus"
              >
                Withdraw consent
              </button>
            </form>
          ) : (
            <p className="font-strong">Enter your grown-up PIN above to withdraw consent.</p>
          )}
        </section>
      ) : null}

      <section aria-labelledby="history-h" className="flex flex-col gap-3 rounded-card border border-line bg-white p-6">
        <h2 id="history-h" className="text-[22px] font-semibold">
          History
        </h2>
        {history.length === 0 ? (
          <p className="text-ink-muted">No consent choices yet.</p>
        ) : (
          <ul className="flex flex-col gap-2">
            {history.map((entry) => (
              <li key={entry.id} className="flex flex-wrap gap-x-3 border-t border-line pt-2 first:border-t-0 first:pt-0">
                <span className="font-strong">
                  {purposeLabels[entry.purpose] ?? entry.purpose}: {entry.action === "granted" ? "given" : "withdrawn"}
                </span>
                <span className="text-ink-muted">{date(entry.recordedAt)}</span>
                {entry.method ? <span className="text-ink-muted">{methodLabels[entry.method]}</span> : null}
                <span className="text-ink-muted">Notice {entry.noticeVersion}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </main>
  );
}
