import { AccessDeniedError, aiLevels, getChildProfile, getConsentStatus, getGrownUpPinStatus } from "@storybook-studio/db/access";
import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { AiConsentNotice } from "@/components/children/AiConsentNotice";
import { AiLevelDetails } from "@/components/children/AiLevelDetails";
import { AiLevelPicker } from "@/components/children/AiLevelPicker";
import { ChildAvatar } from "@/components/children/ChildAvatar";
import { GrownUpPinGate } from "@/components/grownUp/GrownUpPinGate";
import { BackLink } from "@/components/ui/BackLink";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { FlashToast } from "@/components/toast/FlashToast";
import { Notice } from "@/components/ui/Notice";
import { TextLink } from "@/components/ui/TextLink";
import { currentParent } from "@/lib/auth";
import { getBindings } from "@/lib/bindings";
import { setChildAiLevelAction } from "@/lib/children/actions";
import { aiLevelCopy } from "@/lib/children/aiHelp";
import { ageBandLabels, aiLevelLabels } from "@/lib/children/labels";
import { childDetailsPathFor } from "@/lib/grownUp/paths";

export const metadata: Metadata = { title: "Child details" };

// Per request: it depends on the session.
export const dynamic = "force-dynamic";

const errors: Readonly<Record<string, string>> = {
  pin: "Enter your grown-up PIN first.",
  invalid: "Pick Off, Light or Full.",
  failed: "We couldn’t change that. Please try again.",
};

// One child's page (SS-232): their profile and their AI level, which only the
// grown-up PIN opens. The data-access layer allows the family's own parent; any
// other child is "not found". It works without consent, so AI can always be turned off.
export default async function ChildDetailsPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ childId: string }>;
  readonly searchParams: Promise<{ aiSaved?: string; aiError?: string; pinError?: string }>;
}) {
  const { childId } = await params;
  const parent = await currentParent();
  if (!parent) redirect("/sign-in");
  const here = childDetailsPathFor(childId);
  if (here === null) notFound();
  const { db } = await getBindings();
  const ctx = { db, actor: parent };
  const [child, status, pin] = await Promise.all([
    getChildProfile(ctx, childId),
    getConsentStatus(ctx, parent.familyId),
    getGrownUpPinStatus(ctx, parent.familyId),
  ]).catch((error: unknown) => {
    if (error instanceof AccessDeniedError) notFound();
    throw error;
  });
  const { aiSaved, aiError, pinError } = await searchParams;
  const band = ageBandLabels[child.ageBand];
  const current = aiLevelLabels[child.aiLevel].name;

  return (
    <main className="mx-auto flex max-w-6xl flex-col gap-6 px-4 py-6 text-ink sm:px-8">
      <BackLink href="/family/children">Back to your children</BackLink>
      <header className="flex flex-col items-start gap-5 rounded-card bg-cover-rose px-6 py-7 sm:flex-row sm:items-center sm:px-9">
        <span className="flex-none rounded-full bg-white p-1.5 shadow-sm">
          <ChildAvatar avatar={child.avatar} size={104} />
        </span>
        <div className="flex min-w-0 flex-col gap-2 text-lg leading-relaxed">
          <h1 className="text-[34px] leading-[1.1] font-semibold wrap-anywhere sm:text-[42px]">{child.nickname}</h1>
          <p>
            <span className="font-strong">{band.mode}</span> · {band.ages}
          </p>
          <p>{band.about}</p>
        </div>
      </header>

      <Card id="ai" aria-labelledby="ai-h" padding="md" className="scroll-mt-4">
        <h2 id="ai-h" className="text-[22px] font-semibold wrap-anywhere">
          AI help for {child.nickname}
        </h2>
        <p>
          <span className="font-strong">Now: {current}.</span> {aiLevelCopy[child.aiLevel].tagline}.
        </p>
        <div className="flex flex-col gap-1.5 leading-relaxed text-ink-muted">
          <p>
            Some children want to do every bit themselves. Others love a nudge when the page stays blank. AI only ever works from
            your child’s own drawings and words, it never writes a story for them, and every AI result is labeled.
          </p>
          <p>
            In a book {child.nickname} is part of, the helpers follow this level for everyone working on it, grown-ups too. If two
            children share a book, the lower level applies.
          </p>
        </div>
        {status.granted.includes("ai_features") ? null : <AiConsentNotice />}
        {aiError ? (
          <Notice role="alert" tone="danger">
            {errors[aiError] ?? errors.failed}
          </Notice>
        ) : aiSaved ? (
          <FlashToast topic="aiSaved" message="Saved." />
        ) : null}
        {pin.unlocked ? (
          <form action={setChildAiLevelAction} className="flex flex-col gap-4">
            <input type="hidden" name="childProfileId" value={child.id} />
            <fieldset>
              <legend className="mb-1 font-strong">Pick a level, then save</legend>
              <AiLevelPicker picked={child.aiLevel} idPrefix="ai-level" required />
            </fieldset>
            <Button type="submit" className="max-w-full self-start wrap-anywhere">
              Save AI level for {child.nickname}
            </Button>
          </form>
        ) : (
          <>
            <GrownUpPinGate id="ai-pin" status={pin} next={here} purpose="change the AI level" error={pinError} />
            <h3 className="text-lg font-semibold">What each level includes</h3>
            <div className="grid items-start gap-3 lg:grid-cols-3">
              {aiLevels.map((level) => (
                <div key={level} className="rounded-card bg-paper p-4">
                  <h4 className="mb-2 text-lg font-strong">
                    {aiLevelLabels[level].name}: {aiLevelCopy[level].tagline}
                  </h4>
                  <AiLevelDetails level={level} />
                </div>
              ))}
            </div>
          </>
        )}
      </Card>

      <Card aria-labelledby="data-h" padding="md" gap={2}>
        <h2 id="data-h" className="text-[22px] font-semibold wrap-anywhere">
          {child.nickname}’s data
        </h2>
        <p className="leading-relaxed text-ink-muted">See what we keep and when AI helped, download it, or delete the profile.</p>
        <TextLink href="/settings/privacy" className="self-start">
          Go to your children’s data
        </TextLink>
      </Card>
    </main>
  );
}
