import { checkWaitlistLeaveLink } from "@storybook-studio/db/access";
import type { Metadata } from "next";
import Link from "next/link";
import { eyebrowClass, marketingLinkClass, MarketingShell, stateCardClass } from "@/components/marketing/MarketingShell";
import { Button, buttonClass } from "@/components/ui/Button";
import { errorName, serverLog } from "@/lib/log";
import { leaveWaitlistAction } from "@/lib/waitlist/actions";
import { waitlistDatabase } from "@/lib/waitlist/server";

export const metadata: Metadata = {
  title: "Leave the waitlist",
  robots: { index: false, follow: false },
  // The link's token is in the address: never send it on as a referrer.
  referrer: "no-referrer",
};

// Per request: it checks the link's token.
export const dynamic = "force-dynamic";

// The page the "leave the waitlist" link in every waitlist email opens
// (SS-45). Opening it deletes nothing: it asks first, so a mail scanner that
// follows the link can't take anyone off the list. The button posts the token
// to the server action, which deletes that one address. The page never shows
// the address or whether it was confirmed.

const headingClass = "font-display text-[26px] leading-tight md:text-[32px]";

type View = "ask" | "done" | "invalid" | "failed";

async function viewFor(params: Record<string, string | string[] | undefined>): Promise<View> {
  if (params.done === "1") return "done";
  if (params.failed === "1") return "failed";
  if (params.invalid === "1" || typeof params.token !== "string") return "invalid";
  try {
    return (await checkWaitlistLeaveLink(await waitlistDatabase(), params.token)) ? "ask" : "invalid";
  } catch (error) {
    serverLog.log("error", "waitlist.leave_check_failed", { error: errorName(error), alert: true });
    return "failed";
  }
}

export default async function WaitlistLeavePage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const params = await searchParams;
  const view = await viewFor(params);

  if (view === "ask") {
    return (
      <MarketingShell>
        <form action={leaveWaitlistAction} className={stateCardClass} data-testid="waitlist-leave-ask">
          <input type="hidden" name="token" value={typeof params.token === "string" ? params.token : ""} />
          <p className={eyebrowClass}>The waitlist</p>
          <h1 className={headingClass}>Leave the waitlist?</h1>
          <p>We’ll delete your email address from the list straight away, and we won’t email you about our launch.</p>
          <p className="text-sm leading-snug text-ink-muted">
            Copies in our backups are gone within 30 days. Our{" "}
            <a href="/privacy#waitlist" className={marketingLinkClass}>
              privacy notice
            </a>{" "}
            has the details.
          </p>
          <div className="flex flex-wrap items-center gap-3">
            <Button type="submit" variant="danger">
              Leave the waitlist
            </Button>
            <Link href="/" className={buttonClass("secondary")}>
              Stay on the list
            </Link>
          </div>
        </form>
      </MarketingShell>
    );
  }

  return (
    <MarketingShell>
      <div className={stateCardClass} data-testid={`waitlist-leave-${view}`}>
        <p className={eyebrowClass}>The waitlist</p>
        {view === "done" ? (
          <>
            <h1 className={headingClass}>You’ve left the waitlist</h1>
            <p>We’ve deleted your email address from the list. Copies in our backups are gone within 30 days.</p>
          </>
        ) : view === "failed" ? (
          <>
            <h1 className={headingClass}>Something went wrong</h1>
            <p>We couldn’t take you off the list just now. Please open the link from your email again in a little while.</p>
          </>
        ) : (
          <>
            <h1 className={headingClass}>This link no longer works</h1>
            <p>
              It may have been used already, or a newer email from us replaced it. If you’re still getting our emails, use the link in the newest one. To
              get a fresh link, enter your email address on the waitlist form again.
            </p>
          </>
        )}
        <div>
          <Link href="/" className={buttonClass("secondary")}>
            Back to the home page
          </Link>
        </div>
      </div>
    </MarketingShell>
  );
}
