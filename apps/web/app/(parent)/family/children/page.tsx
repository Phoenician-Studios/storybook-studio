import { ageBands, childAvatars, defaultAiLevelByMode, getConsentStatus, getGrownUpPinStatus, listChildProfiles } from "@storybook-studio/db/access";
import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { AiConsentNotice } from "@/components/children/AiConsentNotice";
import { AiLevelPicker } from "@/components/children/AiLevelPicker";
import { avatarArt, ChildAvatar } from "@/components/children/ChildAvatar";
import { GrownUpPinGate } from "@/components/grownUp/GrownUpPinGate";
import { PageHero } from "@/components/parent/PageHero";
import { currentParent } from "@/lib/auth";
import { getBindings } from "@/lib/bindings";
import { createChildProfileAction } from "@/lib/children/actions";
import { ageBandLabels, aiLevelLabels } from "@/lib/children/labels";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { CollapsibleCard } from "@/components/ui/CollapsibleCard";
import { Notice } from "@/components/ui/Notice";
import { BackLink } from "@/components/ui/BackLink";
import { TextLink } from "@/components/ui/TextLink";

export const metadata: Metadata = { title: "Your children" };

// Per request: it depends on the session and the family's consent.
export const dynamic = "force-dynamic";

// Product plan §10 Q2 (decided, SS-174): every new child starts at AI Off.
// The add form pre-selects the default when every age mode shares it; the
// parent can pick Light or Full instead. Left empty, the server applies the
// mode's default (SS-82). A level is required only if no mode had a default.
const modeDefaults = Object.values(defaultAiLevelByMode);
const aiLevelRequired = modeDefaults.every((level) => level === null);
const sharedDefaultAiLevel = modeDefaults.every((level) => level === modeDefaults[0]) ? (modeDefaults[0] ?? null) : null;

const errors: Record<string, string> = {
  invalid: "Check the details: a first name or nickname (letters only), an age group, an avatar, a 4-digit PIN and an AI level.",
  pin_mismatch: "The two PINs don’t match. Please type the same 4 digits twice.",
  pin_conflict: "That’s your grown-up PIN. Pick a different PIN for your child.",
  pin: "Enter your grown-up PIN first.",
  vpc: "Give parental consent first. You can add children once you have.",
  failed: "We couldn’t add that profile. Please try again.",
};

const focus = "focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-focus";
const field = `min-h-control rounded-field border-card border-field bg-white px-3 text-lg text-ink ${focus}`;
const choice = "flex min-h-control cursor-pointer items-center gap-3 rounded-card border-card border-line bg-white p-3 has-[:checked]:border-teal has-[:checked]:bg-teal-soft has-[:focus-visible]:outline-3 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-focus";
const radio = "h-5 w-5 flex-none accent-teal";
// The family's child profiles and the form to add one (SS-63). A profile
// holds only a nickname, an age band (Junior or Explorer mode), a preset
// avatar, a PIN and the parent's AI level. Before verifiable parental consent
// the form isn't shown, and the server refuses the write either way.
export default async function ChildrenPage({
  searchParams,
}: {
  readonly searchParams: Promise<{ open?: string; added?: string; error?: string; pinError?: string }>;
}) {
  const parent = await currentParent();
  if (!parent) redirect("/sign-in");
  const { db } = await getBindings();
  const ctx = { db, actor: parent };
  const [status, children, pin] = await Promise.all([
    getConsentStatus(ctx, parent.familyId),
    listChildProfiles(ctx, parent.familyId),
    getGrownUpPinStatus(ctx, parent.familyId),
  ]);
  const { open, added, error, pinError } = await searchParams;
  const message = error ? (errors[error] ?? errors.failed) : null;

  // The form starts closed so the page stays calm (SS-225). It opens when the parent was sent to it: from the
  // bookshelf or the PIN gate (`open`), or with a message to read. With no children yet, adding one is all there is to do.
  const addOpen = open === "add" || message !== null || children.length === 0;

  return (
    <main className="mx-auto flex max-w-5xl flex-col gap-6 px-4 py-6 text-ink sm:px-8">
      <BackLink href="/family">Back to your bookshelf</BackLink>
      <PageHero scene="children" title="Your children">
        <p>
          Every storyteller gets a place of their own: a name for the cover, an animal friend, a secret PIN, and just as much AI
          help as you’re comfortable with. Pick a child to see their details and change their AI help.
        </p>
      </PageHero>

      {added ? (
        <Notice role="status" strong>
          Profile added. Start kid mode from your bookshelf, hand over the device, and let the story begin.
        </Notice>
      ) : null}

      <Card aria-labelledby="list-h">
        <h2 id="list-h" className="text-[22px] font-semibold">
          Meet your storytellers
        </h2>
        {children.length === 0 ? (
          <div className="flex flex-col gap-1 leading-relaxed">
            <p className="font-strong">No children yet.</p>
            <p className="text-ink-muted">Add your first author below. It takes about a minute, and then they can start their very first book.</p>
          </div>
        ) : (
          <ul className="grid gap-3 sm:grid-cols-2">
            {children.map((child) => (
              <li key={child.id}>
                <Link href={`/family/children/${child.id}`} className={`flex h-full items-center gap-4 rounded-card border-card border-transparent bg-paper p-4 transition-colors duration-150 hover:border-teal motion-reduce:transition-none ${focus}`}>
                  <ChildAvatar avatar={child.avatar} size={64} />
                  <span className="min-w-0 flex-1">
                    <span className="block text-lg font-strong wrap-anywhere">{child.nickname}</span>
                    <span className="block text-sm text-ink-muted">
                      {ageBandLabels[child.ageBand].mode} · {ageBandLabels[child.ageBand].ages} · AI help:{" "}
                      {aiLevelLabels[child.aiLevel].name}
                    </span>
                    <span className="block font-strong text-teal">See details</span>
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </Card>

      {status.vpc ? (
        // The key closes it again once a child is added, even if the parent had opened it by hand.
        <CollapsibleCard
          key={children.length}
          id="add"
          title="Add a child"
          summary="Make a place for a new author. It takes about a minute."
          open={addOpen}
        >
          <p className="leading-relaxed text-ink-muted">
            A new author joins the family! Tell us what to call them and let them help pick an animal. We only keep a first name or nickname, an age group, an avatar and a PIN. No email, password, birthday,
            surname, school, photo or location.
          </p>
          <p role="alert" aria-live="assertive" className="font-strong text-error empty:hidden">
            {message ?? ""}
          </p>
          {pin.unlocked ? (
          <form action={createChildProfileAction} className="flex flex-col gap-5">
            <label className="flex flex-col gap-1.5">
              <span className="font-strong">First name or nickname</span>
              <span id="nickname-hint" className="text-sm text-ink-muted">
                This is the name we use for their books and credits. Letters only, up to 30. A nickname is fine.
              </span>
              <input
                name="nickname"
                required
                data-error="Enter a first name or nickname."
                maxLength={30}
                autoComplete="off"
                aria-describedby="nickname-hint"
                className={field}
              />
            </label>

            <fieldset className="flex flex-col gap-2">
              <legend className="mb-1 font-strong">Age group</legend>
              <p className="text-ink-muted">This sets how your child plans a story, so it fits where they are now.</p>
              <div className="grid gap-2 sm:grid-cols-2">
                {ageBands.map((band) => (
                  <label key={band} className={choice}>
                    <input type="radio" name="ageBand" value={band} required data-error="Pick an age group." className={radio} />
                    <span>
                      <span className="font-strong">{ageBandLabels[band].mode}</span> · {ageBandLabels[band].ages}
                      <span className="block text-ink-muted">{ageBandLabels[band].about}</span>
                    </span>
                  </label>
                ))}
              </div>
            </fieldset>

            <fieldset className="flex flex-col gap-2">
              <legend className="mb-1 font-strong">Avatar</legend>
              <p className="text-ink-muted">The friendly face your child taps to sign in. Never a photo.</p>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                {childAvatars.map((avatar) => (
                  <label key={avatar} className={choice}>
                    <input type="radio" name="avatar" value={avatar} required data-error="Pick an avatar." className={radio} />
                    <ChildAvatar avatar={avatar} size={48} />
                    <span className="font-strong">{avatarArt[avatar].label}</span>
                  </label>
                ))}
              </div>
            </fieldset>

            <fieldset className="flex flex-col gap-2">
              <legend className="mb-1 font-strong">Their PIN</legend>
              <p id="pin-hint" className="text-sm text-ink-muted">
                4 digits your child uses to sign in under your account. Not your grown-up PIN or password.
              </p>
              <div className="flex flex-wrap gap-4">
                <label className="flex flex-col gap-1.5">
                  <span>PIN</span>
                  <input
                    type="password"
                    name="pin"
                    required
                    data-error="Enter all 4 digits."
                    inputMode="numeric"
                    pattern="[0-9]{4}"
                    minLength={4}
                    maxLength={4}
                    autoComplete="new-password"
                    aria-describedby="pin-hint"
                    className={`${field} w-32 tracking-[0.5em]`}
                  />
                </label>
                <label className="flex flex-col gap-1.5">
                  <span>Type it again</span>
                  <input
                    type="password"
                    name="pinConfirm"
                    required
                    data-error="Type the 4 digits again."
                    data-match="pin"
                    data-match-error="The two PINs don’t match."
                    inputMode="numeric"
                    pattern="[0-9]{4}"
                    minLength={4}
                    maxLength={4}
                    autoComplete="new-password"
                    className={`${field} w-32 tracking-[0.5em]`}
                  />
                </label>
              </div>
            </fieldset>

            <fieldset className="flex flex-col gap-2">
              <legend className="mb-1 font-strong">AI help</legend>
              <p className="leading-relaxed text-ink-muted">
                How much help would you like your child to have? Here is exactly what comes with each level. AI only ever works from
                your child’s own drawings and words. It never writes a story for them, and every AI result is labeled. New children
                start with AI off, and you can change this later on their page.
              </p>
              {status.granted.includes("ai_features") ? null : <AiConsentNotice />}
              <AiLevelPicker picked={sharedDefaultAiLevel} idPrefix="add-ai" required={aiLevelRequired} />
            </fieldset>

            <Button type="submit" className="self-start">
              Add child
            </Button>
          </form>
          ) : (
            <GrownUpPinGate id="add-pin" status={pin} next="/family/children?open=add" purpose="add a child" error={open === "add" ? pinError : undefined} />
          )}
        </CollapsibleCard>
      ) : (
        <Card aria-labelledby="consent-h" gap={2} padding="md">
          <h2 id="consent-h" className="text-lg font-semibold">
            Give consent first
          </h2>
          <p className="leading-relaxed text-ink-muted">
            We’d love to meet your storytellers. First, please read our notice to parents and give your consent. It explains what we keep about your child and why. You can add your children right after.
          </p>
          <TextLink href="/consent" className="self-start">
            Read the notice
          </TextLink>
        </Card>
      )}
    </main>
  );
}
