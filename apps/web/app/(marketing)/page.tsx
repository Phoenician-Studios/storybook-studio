import { waitlistPeriods } from "@storybook-studio/policy";
import type { Metadata } from "next";
import type { ReactNode } from "react";
import { TickIcon } from "@/components/marketing/icons";
import { eyebrowClass, MarketingFooter, marketingLinkClass, Wordmark, wrapClass } from "@/components/marketing/MarketingShell";
import { SampleShelf } from "@/components/marketing/SampleShelf";
import { WaitlistForm } from "@/components/marketing/WaitlistForm";
import { buttonClass } from "@/components/ui/Button";
import { recordLandingVisit } from "@/lib/marketing/metrics";
import { openWaitlist } from "@/lib/waitlist/server";

export const metadata: Metadata = {
  title: { absolute: "Storybook Studio: you’re the authors and illustrators, we’re the publisher" },
  description:
    "Your child writes the story and draws every picture. You approve it. We print it, bind it and ship it to your door. Sign in or set up your family.",
};

// Per request: whether the page offers sign-in or the waitlist form depends on this environment's settings.
export const dynamic = "force-dynamic";

// The landing page (SS-45), design B: "a real publisher for young authors".
// Aimed at parents. The copy is a draft: every safety line needs legal review
// before launch (docs/waitlist.md). No prices (SS-46), no testimonials,
// statistics, awards or dates, and the sample books are synthetic.
// "Storybook Studio" is a working name (SS-47).
//
// Its buttons go to /sign-in, where a parent signs in or registers (SS-213).
// Only where the waitlist is switched on (WAITLIST_OPEN, off everywhere today)
// do they lead to the waitlist form instead. It reads nothing from the
// database: it only asks whether the waitlist is open here (settings). Each
// visit is counted on the server (SS-48, `landing.viewed`: no IDs, no
// cookie, no script); bots and prefetches aren't.

const h2Class = "font-display text-[30px] leading-[1.08] md:text-[44px]";
const h3Class = "font-display text-[22px] leading-tight md:text-[26px]";
const ledeClass = "text-[17px] md:text-xl";
const sectionClass = `${wrapClass} py-14 md:py-22`;
const twoColumns = "grid grid-cols-1 items-start gap-8 md:grid-cols-2 md:gap-20";
const navLinkClass =
  "hidden min-h-control items-center rounded-sm text-[15px] font-strong text-ink hover:underline focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-focus lg:inline-flex";

function Tick({ children }: { readonly children: ReactNode }) {
  return (
    <li className="flex items-start gap-3">
      <TickIcon className="mt-1 flex-none text-teal" />
      <span>{children}</span>
    </li>
  );
}

const steps = [
  { title: "Plan", kicker: "The outline", text: "Your child shapes the story with simple cards: who it’s about, where it happens, what goes wrong and how it ends." },
  {
    title: "Write and draw",
    kicker: "The manuscript",
    text: "They write the words and draw the pictures themselves, page by page. You can write and draw alongside them, or leave them to it.",
  },
  {
    title: "Approve",
    kicker: "The editor’s sign-off",
    text: "That’s you. Nothing is printed or shared until you’ve read the book and approved it with your own grown-up PIN.",
  },
  { title: "Printed book", kicker: "Off to press", text: "We print and bind the book and ship it to your home. The digital flipbook matches the printed pages." },
] as const;

const bookSpecs = [
  { term: "Softcover", detail: "8 × 8 in, 24 to 32 pages" },
  { term: "Hardcover", detail: "8.5 × 8.5 in, 24 to 32 pages, premium paper" },
  { term: "Digital flipbook", detail: "The same pages as the printed book, to read together on a screen" },
  { term: "About the Author", detail: "Every book closes with an author page and the date, as a keepsake" },
] as const;

const aiNotes = [
  {
    title: "Kid first, AI second",
    text: "AI only ever starts from your child’s own drawing, sentence or idea. It can’t make a book from a prompt. The story helper only asks questions. You set the AI level for each child: Off, Light or Full.",
  },
  {
    title: "The original is always kept",
    text: "If your child tries an AI version of a drawing, their own drawing stays selected and is never replaced. Anything AI helped with is labelled.",
  },
  {
    title: "No ads or trackers",
    text: "No advertising and no ad trackers. Children’s screens carry no third-party analytics, pixels or social features.",
  },
] as const;

export default async function HomePage() {
  const [waitlist] = await Promise.all([openWaitlist(), recordLandingVisit()]);
  const action = waitlist ? { href: "#waitlist", label: "Join the waitlist" } : { href: "/sign-in", label: "Get started" };
  return (
    <div id="top" className="text-base leading-relaxed md:text-[17px]">
      <header className="border-b border-ink">
        <div className={`${wrapClass} flex min-h-16 items-center justify-between gap-6 md:min-h-[72px]`}>
          <Wordmark />
          <nav aria-label="Main" className="flex items-center gap-7">
            <a href="#how" className={navLinkClass}>
              How it works
            </a>
            <a href="#book" className={navLinkClass}>
              The book
            </a>
            <a href="#safety" className={navLinkClass}>
              Privacy and AI
            </a>
            <a href="#pricing" className={navLinkClass}>
              Pricing
            </a>
            <a href={action.href} className={buttonClass("primary", "max-md:px-3 max-md:text-[15px]")}>
              {waitlist ? action.label : "Sign in"}
            </a>
          </nav>
        </div>
      </header>

      <main>
        <section className={`${wrapClass} pt-12 pb-10 md:pt-22 md:pb-16`}>
          <div className="flex flex-col gap-10">
            <p className={eyebrowClass}>For parents of authors and illustrators aged 5 to 12</p>
            <h1 className="max-w-[1040px] font-display text-[40px] leading-[1.05] md:text-[72px] md:leading-[1.02]">
              You’re the authors and illustrators. We’re the publisher.
            </h1>
            <div className={twoColumns}>
              <p className={ledeClass}>
                Your child writes the story and draws every picture. You read it and give the final approval. Then we do what a publisher does: print it
                properly, bind it and ship it to your door, with a digital flipbook to read together.
              </p>
              <div className="flex flex-col gap-3.5">
                <div className="flex flex-wrap items-center gap-3">
                  <a href={action.href} className={buttonClass("primary", "max-md:w-full")}>
                    {action.label}
                  </a>
                  <a href="#how" className={buttonClass("secondary", "max-md:w-full")}>
                    See how it works
                  </a>
                </div>
                <p className="text-sm leading-snug text-ink-muted">
                  {waitlist ? "We aren’t open yet. Leave your email and we’ll write to you when we are." : "For parents and guardians. Sign in, or set up your family if you’re new here."}
                </p>
              </div>
            </div>
          </div>
        </section>

        <SampleShelf />

        <section id="how" aria-labelledby="how-h" className={sectionClass}>
          <div className="flex flex-col gap-10">
            <div className="flex flex-col gap-3">
              <p className={eyebrowClass}>How it works</p>
              <h2 id="how-h" className={h2Class}>
                From a first idea to a bound book
              </h2>
            </div>
            <ol className="grid grid-cols-1 border-t border-ink md:grid-cols-2 xl:grid-cols-4">
              {steps.map((step, index) => (
                <li
                  key={step.title}
                  className="flex flex-col gap-2.5 border-t border-line py-5 first:border-t-0 md:border-t-0 md:border-l md:px-6 md:pt-6 md:pb-2 md:first:border-l-0 md:first:pl-0 md:nth-[3]:border-l-0 md:nth-[3]:pl-0 xl:nth-[3]:border-l xl:nth-[3]:pl-6"
                >
                  <div className="flex items-baseline gap-3">
                    <span aria-hidden="true" className="font-display text-[44px] leading-none md:text-[56px]">
                      {index + 1}
                    </span>
                    <h3 className={h3Class}>
                      <span className="sr-only">Step {index + 1}: </span>
                      {step.title}
                    </h3>
                  </div>
                  <p className={eyebrowClass}>{step.kicker}</p>
                  <p>{step.text}</p>
                </li>
              ))}
            </ol>
          </div>
        </section>

        <div className={wrapClass}>
          <hr className="border-line" />
        </div>
        <section id="book" aria-labelledby="book-h" className={sectionClass}>
          <div className={twoColumns}>
            <div className="flex flex-col gap-4">
              <p className={eyebrowClass}>The book</p>
              <h2 id="book-h" className={h2Class}>
                A real book, properly made
              </h2>
              <p className={ledeClass}>
                Not a printout. A bound book that credits your child as author and illustrator, made to sit on the shelf next to the ones they love to
                read.
              </p>
            </div>
            <dl className="border-t border-ink">
              {bookSpecs.map((spec) => (
                <div key={spec.term} className="flex flex-col gap-1.5 border-t border-line py-5.5 first:border-t-0">
                  <dt className="font-display text-[22px] leading-tight">{spec.term}</dt>
                  <dd className="text-ink-muted">{spec.detail}</dd>
                </div>
              ))}
            </dl>
          </div>
        </section>

        <div className={wrapClass}>
          <hr className="border-line" />
        </div>
        <section id="safety" aria-labelledby="safety-h" className={sectionClass}>
          <div className="flex flex-col gap-12">
            <div className={twoColumns}>
              <div className="flex flex-col gap-4">
                <p className={eyebrowClass}>Privacy and AI</p>
                <h2 id="safety-h" className={h2Class}>
                  A note to parents
                </h2>
                <p className={ledeClass}>A publisher looks after its authors. Ours are children, so we hold ourselves to stricter rules.</p>
                <p>
                  Nothing starts without you. We ask for your consent before your child creates a profile or makes anything. A child’s profile holds a
                  nickname, an age band, an avatar and a PIN, and nothing else.
                </p>
              </div>
              <div className="border-t border-ink">
                {aiNotes.map((note) => (
                  <div key={note.title} className="flex flex-col gap-1.5 border-t border-line py-5.5 first:border-t-0">
                    <h3 className={h3Class}>{note.title}</h3>
                    <p>{note.text}</p>
                  </div>
                ))}
              </div>
            </div>
            <div className="flex flex-col gap-5 border-t border-ink pt-7">
              <h3 className={h3Class}>What we promise parents</h3>
              <ul className="grid grid-cols-1 gap-x-20 gap-y-3.5 md:grid-cols-2">
                <Tick>We never show ads to you or your child.</Tick>
                <Tick>We don’t sell your family’s information.</Tick>
                <Tick>Your child’s stories and drawings are not used to train AI.</Tick>
                <Tick>
                  You can download your child’s work, or delete it, at any time from your parent account. Deleting starts straight away; copies in our
                  backups are gone within 30 days.
                </Tick>
              </ul>
              <p className="text-sm leading-snug text-ink-muted">
                The full details are in our{" "}
                <a href="/privacy" className={marketingLinkClass}>
                  privacy notice
                </a>
                .
              </p>
            </div>
          </div>
        </section>

        <div className={wrapClass}>
          <hr className="border-line" />
        </div>
        <section id="pricing" aria-labelledby="pricing-h" className={sectionClass}>
          <div className={twoColumns}>
            <div className="flex flex-col gap-4">
              <p className={eyebrowClass}>Pricing</p>
              <h2 id="pricing-h" className={h2Class}>
                Prices are still being set
              </h2>
              <p className={ledeClass}>We’ll publish them here before you can order a printed book.</p>
            </div>
            <ul className="border-t border-ink">
              {[
                "A printed softcover or hardcover book, shipped to your home.",
                "A digital flipbook of the same book.",
                "Only the parent account is ever charged. Children can’t buy anything.",
              ].map((line) => (
                <li key={line} className="flex items-start gap-3 border-t border-line py-4.5 first:border-t-0">
                  <TickIcon className="mt-1 flex-none text-teal" />
                  <span>{line}</span>
                </li>
              ))}
            </ul>
          </div>
        </section>

        {waitlist ? (
          <>
            <div className={wrapClass}>
              <hr className="border-ink" />
            </div>
            <section id="waitlist" aria-labelledby="waitlist-h" className={sectionClass}>
              <div className={twoColumns}>
                <div className="flex flex-col gap-4">
                  <p className={eyebrowClass}>Not open yet</p>
                  <h2 id="waitlist-h" className={h2Class}>
                    Join the waitlist
                  </h2>
                  <p className={ledeClass}>For parents and guardians. Leave your email and we’ll write to you when Storybook Studio opens.</p>
                  <ul className="flex flex-col gap-3">
                    <Tick>We ask for your email address and nothing else.</Tick>
                    <Tick>We send one email first, so you can confirm it’s really you.</Tick>
                    <Tick>We don’t ask for anything about your child here.</Tick>
                    <Tick>We’ll only email you news about our launch, and every email has a link to leave the list.</Tick>
                  </ul>
                </div>
                <WaitlistForm siteKey={waitlist.siteKey} linkHours={waitlistPeriods.confirmLinkHours} maxEmails={waitlistPeriods.maxConfirmationEmails} />
              </div>
            </section>
          </>
        ) : null}
      </main>

      <MarketingFooter />
    </div>
  );
}
