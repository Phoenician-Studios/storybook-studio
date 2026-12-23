import { confirmWaitlist, type ConfirmWaitlistResult } from "@storybook-studio/db/access";
import type { Metadata } from "next";
import Link from "next/link";
import { eyebrowClass, marketingLinkClass, MarketingShell, stateCardClass } from "@/components/marketing/MarketingShell";
import { buttonClass } from "@/components/ui/Button";
import { errorName, serverLog } from "@/lib/log";
import { recordMarketing } from "@/lib/marketing/metrics";
import { openWaitlist, waitlistDatabase } from "@/lib/waitlist/server";

export const metadata: Metadata = {
  title: "Confirm your email",
  robots: { index: false, follow: false },
  // The link's token is in the address: never send it on as a referrer.
  referrer: "no-referrer",
};

// Per request: it acts on the link's token.
export const dynamic = "force-dynamic";

// The page the confirmation email's link opens (SS-45, the "Waitlist states"
// board, state 4). Opening it is the second half of the double opt-in: the
// address joins the list here and nowhere else. The token is the only thing
// that lets this page touch a row, and only its own row; a link that is
// expired, replaced or made up changes nothing and learns nothing.

const headingClass = "font-display text-[26px] leading-tight md:text-[32px]";

async function confirm(token: unknown): Promise<ConfirmWaitlistResult | { status: "failed" }> {
  try {
    const result = await confirmWaitlist(await waitlistDatabase(), token);
    serverLog.log("info", "waitlist.confirm", { outcome: result.status });
    // Counted once, when the address joins the list (SS-48); a used link opened again isn't.
    if (result.status === "confirmed") await recordMarketing({ name: "waitlist.confirmed" });
    return result;
  } catch (error) {
    serverLog.log("error", "waitlist.confirm_failed", { error: errorName(error), alert: true });
    return { status: "failed" };
  }
}

export default async function WaitlistConfirmPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { token } = await searchParams;
  const result = await confirm(typeof token === "string" ? token : null);

  if (result.status === "confirmed" || result.status === "already_confirmed") {
    return (
      <MarketingShell>
        <div className={stateCardClass} data-testid={`waitlist-${result.status}`}>
          <p className={eyebrowClass}>Confirmed</p>
          <h1 className={headingClass}>{result.status === "confirmed" ? "You’re on the waitlist" : "You’re already on the waitlist"}</h1>
          <p>
            {result.status === "confirmed" ? "Thank you. " : "This link has been used, and that’s fine: "}We’ll email{" "}
            <b className="font-strong break-all">{result.email}</b> when Storybook Studio opens.
          </p>
          <p className="text-sm leading-snug text-ink-muted">
            Every email we send has a link to leave the list. Our{" "}
            <a href="/privacy#waitlist" className={marketingLinkClass}>
              privacy notice
            </a>{" "}
            explains how we use your address.
          </p>
          <div>
            <Link href="/" className={buttonClass("secondary")}>
              Back to the home page
            </Link>
          </div>
        </div>
      </MarketingShell>
    );
  }

  const expired = result.status === "expired";
  // The form is closed (SS-213): there is no new link to offer, only sign-in.
  const formOpen = (await openWaitlist()) !== null;
  return (
    <MarketingShell>
      <div className={stateCardClass} data-testid={`waitlist-${result.status}`}>
        <p className={eyebrowClass}>Not confirmed</p>
        <h1 className={headingClass}>{result.status === "failed" ? "Something went wrong" : expired ? "This link has expired" : "This link doesn’t work"}</h1>
        {result.status === "failed" ? (
          <p>We couldn’t confirm your address just now. Please open the link from your email again in a little while.</p>
        ) : (
          <p>
            {expired ? "Confirmation links work for 24 hours. " : "A confirmation link works once, for 24 hours, and a newer email replaces an older link. "}
            You’re not on the waitlist{" "}
            {formOpen ? "yet. Enter your email address again and we’ll send you a new link." : "and it’s closed for now. You can sign in or set up your family instead."}
          </p>
        )}
        <div>
          <Link href={formOpen ? "/#waitlist" : "/sign-in"} className={buttonClass("primary")}>
            {formOpen ? "Join the waitlist" : "Sign in"}
          </Link>
        </div>
      </div>
    </MarketingShell>
  );
}
