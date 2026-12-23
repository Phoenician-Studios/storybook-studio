import { getConsentStatus, getGrownUpPinStatus } from "@storybook-studio/db/access";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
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
import { Card } from "@/components/ui/Card";
import { Notice } from "@/components/ui/Notice";
import { TextLink } from "@/components/ui/TextLink";
import { PageHero } from "@/components/parent/PageHero";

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
    <main className="mx-auto flex max-w-6xl flex-wrap items-start gap-8 px-4 pt-9 pb-14 sm:px-8">
      <SetupSteps current={3} />
      <div className="flex min-w-0 flex-[999_1_480px] flex-col gap-5">
        <PageHero scene="privacy" title="Verify you’re a parent">
          <p>
            Your child’s stories belong to your family, so we ask you before anything else. Read what we would collect about your
            child and why, take all the time you need, then give your consent. Nothing about your child is collected before this.
          </p>
        </PageHero>

        {current && status.vpc ? (
          <Card role="status" gap={2} padding="md">
            <p className="font-strong">Consent recorded</p>
            <p className="text-ink-muted">
              {methodLabels[status.vpc.method]} · {status.vpc.recordedAt.toLocaleDateString("en-US", { dateStyle: "medium" })}
            </p>
            <div className="flex flex-wrap gap-4">
              <TextLink href="/family">
                Go to your family
              </TextLink>
              <TextLink href="/settings/consent">
                View consent record
              </TextLink>
            </div>
          </Card>
        ) : (
          <>
            {status.vpc ? (
              <Notice role="status">
                Our notice has changed since you last agreed. Please read it and confirm again.
              </Notice>
            ) : null}
            <DirectNotice notice={directNotice} headingId="notice-h" />
            {verifier && !pin.unlocked ? (
              <GrownUpPinGate status={pin} next="/consent" purpose="give your consent" error={pinError} />
            ) : verifier ? (
              <Card as="div">
              <form action={grantParentalConsent} className="flex flex-col gap-4">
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
              </Card>
            ) : (
              <Notice role="status">
                Parent verification isn’t available yet, so we can’t set up your child’s space. Your own account is ready,
                and nothing about your child has been collected.
              </Notice>
            )}
          </>
        )}
      </div>
    </main>
  );
}
