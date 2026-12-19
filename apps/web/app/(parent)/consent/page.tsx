import { getConsentStatus, getGrownUpPinStatus } from "@storybook-studio/db/access";
import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { AccountShell } from "@/components/account/AccountShell";
import { PrimaryButton } from "@/components/account/fields";
import { SetupSteps } from "@/components/account/SetupSteps";
import { DirectNotice } from "@/components/consent/DirectNotice";
import { checkboxClass, VerifyFields } from "@/components/consent/VerifyFields";
import { GrownUpPinGate } from "@/components/grownUp/GrownUpPinGate";
import { currentParent } from "@/lib/auth";
import { getBindings } from "@/lib/bindings";
import { grantParentalConsent } from "@/lib/consent/actions";
import { directNotice } from "@/lib/consent/notice";
import { methodLabels, vpcVerifierFor } from "@/lib/consent/verifiers";

export const metadata: Metadata = { title: "Verify you’re a parent" };

// Per request: it depends on the session and the family's consent.
export const dynamic = "force-dynamic";

const errors: Record<string, string> = {
  notice: "Please read the notice and tick the box to say you agree.",
  verify: "We couldn’t verify you. Please try again.",
  unavailable: "Parent verification isn’t available yet.",
  pin: "Enter your grown-up PIN first.",
  failed: "We couldn’t record your consent. Please try again.",
};

// Step 3 of family set-up (SS-61): the direct notice, then verifiable
// parental consent, behind the grown-up PIN (SS-65). The (parent) layout lets in only a verified parent; the
// consent record is read through the policy layer for the parent's own family.
export default async function ConsentPage({
  searchParams,
}: {
  readonly searchParams: Promise<{ error?: string; pinError?: string }>;
}) {
  const parent = await currentParent();
  if (!parent) redirect("/sign-in");
  const { db, appEnv } = await getBindings();
  const ctx = { db, actor: parent };
  const [status, pin] = await Promise.all([getConsentStatus(ctx, parent.familyId), getGrownUpPinStatus(ctx, parent.familyId)]);
  const verifier = vpcVerifierFor(appEnv);
  const { error, pinError } = await searchParams;
  const message = error ? (errors[error] ?? null) : null;
  const current = status.vpc !== null && status.vpc.noticeVersion === directNotice.version;

  return (
    <AccountShell>
      <SetupSteps current={3} />
      <div className="flex min-w-0 flex-[999_1_480px] flex-col gap-5">
        <div className="flex flex-col gap-1.5">
          <h1 className="text-[34px] font-semibold">Verify you’re a parent</h1>
          <p className="text-[17px] text-ink-muted">
            Read what we would collect about your child, then give your consent. Nothing about your child is collected
            before this.
          </p>
        </div>

        {current && status.vpc ? (
          <section role="status" className="flex flex-col gap-2 rounded-card border border-line bg-white p-5">
            <p className="font-strong">Consent recorded</p>
            <p className="text-ink-muted">
              {methodLabels[status.vpc.method]} · {status.vpc.recordedAt.toLocaleDateString("en-US", { dateStyle: "medium" })}
            </p>
            <div className="flex flex-wrap gap-4">
              <Link href="/family" className="font-strong text-teal">
                Go to your family
              </Link>
              <Link href="/settings/consent" className="font-strong text-teal">
                View consent record
              </Link>
            </div>
          </section>
        ) : (
          <>
            {status.vpc ? (
              <p role="status" className="rounded-card border border-line bg-white p-4 leading-relaxed">
                Our notice has changed since you last agreed. Please read it and confirm again.
              </p>
            ) : null}
            <DirectNotice notice={directNotice} headingId="notice-h" />
            {verifier && !pin.unlocked ? (
              <GrownUpPinGate status={pin} next="/consent" purpose="give your consent" error={pinError} />
            ) : verifier ? (
              <form action={grantParentalConsent} className="flex flex-col gap-4 rounded-card border-card border-line bg-white p-6">
                <input type="hidden" name="noticeVersion" value={directNotice.version} />
                <VerifyFields method={verifier.method} />
                <label className="flex min-h-control items-start gap-3 font-strong">
                  <input type="checkbox" name="confirmParent" value="yes" required className={checkboxClass} />
                  I have read the notice above. I am this child’s parent or legal guardian, and I agree to Storybook
                  Studio collecting and using my child’s information as it describes.
                </label>
                <p role="alert" aria-live="assertive" className="min-h-6 font-strong text-error">
                  {message ?? ""}
                </p>
                <div>
                  <PrimaryButton>Give consent</PrimaryButton>
                </div>
              </form>
            ) : (
              <p role="status" className="rounded-card border border-line bg-white p-5 leading-relaxed text-ink-muted">
                Parent verification isn’t available yet, so we can’t set up your child’s space. Your own account is ready,
                and nothing about your child has been collected.
              </p>
            )}
          </>
        )}
      </div>
    </AccountShell>
  );
}
