import { ageBands, aiLevels, childAvatars, defaultAiLevelByMode, getConsentStatus, getGrownUpPinStatus, listChildProfiles } from "@storybook-studio/db/access";
import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { avatarArt, ChildAvatar } from "@/components/children/ChildAvatar";
import { GrownUpPinGate } from "@/components/grownUp/GrownUpPinGate";
import { currentParent } from "@/lib/auth";
import { getBindings } from "@/lib/bindings";
import { createChildProfileAction, setChildAiLevelAction } from "@/lib/children/actions";
import { ageBandLabels, aiLevelLabels } from "@/lib/children/labels";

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

const aiErrors: Record<string, string> = {
  pin: "Enter your grown-up PIN first.",
  invalid: "Pick Off, Light or Full.",
  failed: "We couldn’t change that. Please try again.",
};

const focus = "focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-focus";
const field = `min-h-control rounded-field border-card border-field bg-white px-3 text-lg text-ink ${focus}`;
const choice = "flex min-h-control cursor-pointer items-center gap-3 rounded-card border-card border-line bg-white p-3 has-[:checked]:border-teal has-[:checked]:bg-teal-soft has-[:focus-visible]:outline-3 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-focus";
const radio = "h-5 w-5 flex-none accent-teal";
const segment =
  "flex min-h-control min-w-24 cursor-pointer items-center justify-center gap-2 rounded-control px-4 font-strong text-ink-muted has-[:checked]:bg-white has-[:checked]:text-teal has-[:checked]:shadow has-[:focus-visible]:outline-3 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-focus";

// The family's child profiles and the form to add one (SS-63). A profile
// holds only a nickname, an age band (Junior or Explorer mode), a preset
// avatar, a PIN and the parent's AI level. Before verifiable parental consent
// the form isn't shown, and the server refuses the write either way.
export default async function ChildrenPage({
  searchParams,
}: {
  readonly searchParams: Promise<{ added?: string; error?: string; aiSaved?: string; aiError?: string; pinError?: string }>;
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
  const { added, error, aiSaved, aiError, pinError } = await searchParams;
  const aiMessage = aiError ? (aiErrors[aiError] ?? aiErrors.failed) : null;
  const message = error ? (errors[error] ?? errors.failed) : null;

  return (
    <main className="mx-auto flex max-w-3xl flex-col gap-6 px-4 py-8 text-ink sm:px-8">
      <div className="flex flex-col gap-1.5">
        <Link href="/family" className="self-start font-strong text-teal">
          Back to your family
        </Link>
        <h1 className="text-[32px] font-semibold">Your children</h1>
      </div>

      {added ? (
        <p role="status" className="rounded-card border border-line bg-white p-4 font-strong">
          Profile added.
        </p>
      ) : null}

      <section aria-labelledby="list-h" className="flex flex-col gap-3 rounded-card border border-line bg-white p-6">
        <h2 id="list-h" className="text-[22px] font-semibold">
          Children
        </h2>
        {children.length === 0 ? (
          <p className="text-ink-muted">No children yet.</p>
        ) : (
          <ul className="flex flex-col gap-3">
            {children.map((child) => (
              <li key={child.id} className="flex items-center gap-3 rounded-card border border-line p-3">
                <ChildAvatar avatar={child.avatar} />
                <div>
                  <div className="text-lg font-strong">{child.nickname}</div>
                  <div className="text-sm text-ink-muted">
                    {ageBandLabels[child.ageBand].mode} · {ageBandLabels[child.ageBand].ages} · AI help:{" "}
                    {aiLevelLabels[child.aiLevel].name}
                  </div>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      {children.length > 0 ? (
        <section id="ai" aria-labelledby="ai-h" className="flex flex-col gap-4 rounded-card border border-line bg-white p-6">
          <div className="flex flex-col gap-1.5">
            <h2 id="ai-h" className="text-[22px] font-semibold">
              AI help for each child
            </h2>
            <p className="leading-relaxed text-ink-muted">
              AI only ever works from your child’s own drawings and words. It never writes a story for them, and every AI
              result is labeled. Changing a level needs your grown-up PIN.
            </p>
            <p className="text-sm leading-relaxed text-ink-muted">
              In a book a child is part of, the helpers follow that child’s level for everyone working on it, grown-ups
              too. If two children share a book, the lower level applies.
            </p>
          </div>
          <p role="status" aria-live="polite" className="font-strong text-success empty:hidden">
            {aiSaved && !aiMessage ? "Saved." : ""}
          </p>
          <p role="alert" aria-live="assertive" className="font-strong text-error empty:hidden">
            {aiMessage ?? ""}
          </p>
          <ul className="flex flex-col gap-3">
            {children.map((child) => (
              <li key={child.id} className="flex flex-col gap-3 rounded-card border border-line p-4">
                <div className="flex items-center gap-3">
                  <ChildAvatar avatar={child.avatar} size={48} />
                  <div>
                    <div className="text-lg font-strong">{child.nickname}</div>
                    <div className="text-sm text-ink-muted">
                      {ageBandLabels[child.ageBand].mode} · {ageBandLabels[child.ageBand].ages}
                    </div>
                  </div>
                </div>
                {pin.unlocked ? (
                  <form action={setChildAiLevelAction} className="flex flex-col gap-3">
                    <input type="hidden" name="childProfileId" value={child.id} />
                    <fieldset className="flex flex-col gap-2">
                      <legend className="mb-1 font-strong">AI level for {child.nickname}</legend>
                      <div className="flex flex-wrap gap-1 self-start rounded-card bg-[#f4eee3] p-1">
                        {aiLevels.map((level) => (
                          <label key={level} className={segment}>
                            <input
                              type="radio"
                              name="aiLevel"
                              value={level}
                              defaultChecked={child.aiLevel === level}
                              required
                              className={radio}
                            />
                            {aiLevelLabels[level].name}
                          </label>
                        ))}
                      </div>
                    </fieldset>
                    <p className="rounded-card bg-teal-soft px-4 py-3 leading-relaxed">
                      <span className="font-strong">Now: {aiLevelLabels[child.aiLevel].name}.</span>{" "}
                      {aiLevelLabels[child.aiLevel].description}
                    </p>
                    <button type="submit" className={`min-h-control self-start rounded-control bg-teal px-5 font-strong text-white ${focus}`}>
                      Save AI level for {child.nickname}
                    </button>
                  </form>
                ) : (
                  <p className="rounded-card bg-teal-soft px-4 py-3 leading-relaxed">
                    <span className="font-strong">AI level: {aiLevelLabels[child.aiLevel].name}.</span>{" "}
                    {aiLevelLabels[child.aiLevel].description}
                  </p>
                )}
              </li>
            ))}
          </ul>
          {pin.unlocked ? null : (
            <GrownUpPinGate id="ai-pin" status={pin} next="/family/children" purpose="change AI levels" error={pinError} />
          )}
          <dl className="grid gap-2 text-sm leading-relaxed text-ink-muted sm:grid-cols-3">
            {aiLevels.map((level) => (
              <div key={level} className="rounded-card bg-paper p-3">
                <dt className="font-strong text-ink">{aiLevelLabels[level].name}</dt>
                <dd>{aiLevelLabels[level].summary}</dd>
              </div>
            ))}
          </dl>
          <Link href="/settings/privacy" className="self-start font-strong text-teal">
            See each child’s AI help log
          </Link>
        </section>
      ) : null}

      {status.vpc ? (
        <section id="add" aria-labelledby="add-h" className="flex flex-col gap-4 rounded-card border border-line bg-white p-6">
          <div className="flex flex-col gap-1.5">
            <h2 id="add-h" className="text-[22px] font-semibold">
              Add a child
            </h2>
            <p className="leading-relaxed text-ink-muted">
              We only keep a first name or nickname, an age group, an avatar and a PIN. No email, password, birthday,
              surname, school, photo or location.
            </p>
          </div>
          <p role="alert" aria-live="assertive" className="font-strong text-error empty:hidden">
            {message ?? ""}
          </p>
{pin.unlocked ? (
                      <form action={createChildProfileAction} className="flex flex-col gap-5">
            <label className="flex flex-col gap-1.5">
              <span className="font-strong">First name or nickname</span>
              <span id="nickname-hint" className="text-sm text-ink-muted">
                Letters only, up to 30. A nickname is fine.
              </span>
              <input
                name="nickname"
                required
                maxLength={30}
                autoComplete="off"
                aria-describedby="nickname-hint"
                className={field}
              />
            </label>

            <fieldset className="flex flex-col gap-2">
              <legend className="mb-1 font-strong">Age group</legend>
              <div className="grid gap-2 sm:grid-cols-2">
                {ageBands.map((band) => (
                  <label key={band} className={choice}>
                    <input type="radio" name="ageBand" value={band} required className={radio} />
                    <span>
                      <span className="font-strong">{ageBandLabels[band].mode}</span> · {ageBandLabels[band].ages}
                    </span>
                  </label>
                ))}
              </div>
            </fieldset>

            <fieldset className="flex flex-col gap-2">
              <legend className="mb-1 font-strong">Avatar</legend>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                {childAvatars.map((avatar) => (
                  <label key={avatar} className={choice}>
                    <input type="radio" name="avatar" value={avatar} required className={radio} />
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
              <p className="text-sm leading-relaxed text-ink-muted">
                AI only ever works from your child’s own drawings and words. It never writes a story for them, and every
                AI result is labeled. New children start with AI off. You can change this later.
              </p>
              <div className="grid gap-2">
                {aiLevels.map((level) => (
                  <label key={level} className={`${choice} items-start`}>
                    <input
                      type="radio"
                      name="aiLevel"
                      value={level}
                      required={aiLevelRequired}
                      defaultChecked={level === sharedDefaultAiLevel}
                      className={`${radio} mt-0.5`}
                    />
                    <span>
                      <span className="font-strong">{aiLevelLabels[level].name}</span>
                      <span className="block text-sm text-ink-muted">{aiLevelLabels[level].summary}</span>
                    </span>
                  </label>
                ))}
              </div>
            </fieldset>

            <button type="submit" className={`min-h-control self-start rounded-control bg-teal px-5 font-strong text-white ${focus}`}>
              Add child
            </button>
          </form>
          ) : (
            <GrownUpPinGate id="add-pin" status={pin} next="/family/children" purpose="add a child" error={pinError} />
          )}
        </section>
      ) : (
        <section aria-labelledby="consent-h" className="flex flex-col gap-2 rounded-card border-card border-line bg-white p-5">
          <h2 id="consent-h" className="text-lg font-semibold">
            Give consent first
          </h2>
          <p className="leading-relaxed text-ink-muted">
            You can add your children once you’ve read our notice to parents and given your consent.
          </p>
          <Link href="/consent" className="self-start font-strong text-teal">
            Read the notice
          </Link>
        </section>
      )}
    </main>
  );
}
