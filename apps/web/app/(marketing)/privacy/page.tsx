import { retentionPeriods, retentionSchedule, waitlistPeriods, waitlistRetentionSchedule } from "@storybook-studio/policy";
import type { Metadata } from "next";
import { RetentionTable } from "@/components/privacy/RetentionTable";

export const metadata: Metadata = { title: "Privacy notice" };

// The online privacy notice (COPPA §312.4(d)), public. SS-115 publishes its
// retention schedule, rendered from the same source the nightly retention
// jobs read (packages/policy retention.ts), so what we post and what the
// jobs do can't drift apart. The rest of the online notice is still being
// written (SS-112); counsel supplies the final wording before launch.
// INTERIM, pending attorney review. Static: no data access, no script.
export default function PrivacyNoticePage() {
  return (
    <main className="mx-auto flex max-w-3xl flex-col gap-5 p-8 text-ink">
      <p className="self-start rounded-full border border-line bg-paper px-3 py-1 text-[13px] font-strong text-ink">Draft notice: wording pending legal review</p>
      <h1 className="text-3xl font-semibold">Privacy notice</h1>
      <p className="leading-relaxed text-ink-muted">
        The rest of this notice is being written. This part sets out how long we keep your child’s information and how we delete it.
      </p>
      <section aria-labelledby="retention-h" className="flex flex-col gap-3">
        <h2 id="retention-h" className="text-2xl font-semibold">
          How long we keep it
        </h2>
        <p className="leading-relaxed text-ink-muted">
          We keep your child’s information only as long as we need it for the reason we collected it, never indefinitely. A job runs every night to
          delete what has reached the end of its time. Before we delete a draft or the books in an account nobody uses, we tell you, and we never delete
          one sooner than 30 days after telling you.
        </p>
        <RetentionTable rows={retentionSchedule} />
        <p className="leading-relaxed text-ink-muted">
          Deleted information can stay in our backups for up to {retentionPeriods.backupDays} days after it is deleted, then it is gone. If we ever have to
          restore a backup, we delete again everything you had deleted before it is used.
        </p>
      </section>
      {/* SS-213: Google sign-in. New wording, INTERIM, pending attorney review [ATTORNEY]. */}
      <section id="google" aria-labelledby="google-h" className="flex scroll-mt-4 flex-col gap-3">
        <h2 id="google-h" className="text-2xl font-semibold">
          If you sign in with Google
        </h2>
        <p className="leading-relaxed text-ink-muted">
          Signing in with Google is optional and for parents only. Google tells us your name, your email address and an ID for your Google account, and we
          keep them with your parent account until it is deleted. We don’t keep your Google profile picture or any access to your Google account. Google
          learns that you signed in to Storybook Studio. We never send Google anything about your child.
        </p>
      </section>
      {/* SS-45: the waitlist. New wording, INTERIM, pending attorney review [ATTORNEY]. Not part of the direct notice. */}
      <section id="waitlist" aria-labelledby="waitlist-h" className="flex scroll-mt-4 flex-col gap-3">
        <h2 id="waitlist-h" className="text-2xl font-semibold">
          Our waitlist
        </h2>
        <p className="leading-relaxed text-ink-muted">
          Our waitlist for parents and guardians is closed to new sign-ups for now. This is how we look after the addresses already on it. It asked for
          your own email address and nothing else: nothing about your child, and no name. We asked you to confirm you are 18 or older and a parent or
          legal guardian, and we keep the time you did.
        </p>
        <p className="leading-relaxed text-ink-muted">
          You join only after you open the link we emailed you, which works for {waitlistPeriods.confirmLinkHours} hours. We use your address to send
          that one email and, once you have confirmed, news about our launch. We don’t sell it or use it for advertising. Our email provider sends the
          emails for us. The list itself stays in our own database, and we delete the provider’s record of your address within days of each email,
          unless you also have a parent account with us.
        </p>
        <p className="leading-relaxed text-ink-muted">
          Every waitlist email has a link to leave the list. It still works.
        </p>
        <RetentionTable rows={waitlistRetentionSchedule} />
      </section>
    </main>
  );
}
