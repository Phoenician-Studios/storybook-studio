import type { ShareViewBrowser, ShareViewDevice, ShareViewSummary } from "@storybook-studio/db/access";
import { LocalTime } from "@/components/ui/LocalTime";

const devices: Record<ShareViewDevice, string> = { phone: "Phone", tablet: "Tablet", desktop: "Computer", automated: "Automatic", other: "Another device" };
const browsers: Record<ShareViewBrowser, string> = { chrome: "Chrome", safari: "Safari", firefox: "Firefox", edge: "Edge", samsung: "Samsung Internet", other: "another browser" };
const times = (n: number) => (n === 1 ? "once" : `${n.toLocaleString("en-US")} times`);

/** How often one share link was opened, and when lately (SS-105). Never who: we don't know. */
export function ShareLinkViews({ views, automatedViews, recentViews }: ShareViewSummary) {
  return (
    <div className="flex flex-col gap-1 text-sm text-ink-muted">
      <p className="font-strong text-ink">{views === 0 ? "Not opened yet" : `Opened ${times(views)}`}</p>
      {recentViews.length === 0 ? null : (
        <ul aria-label="Latest opens" className="flex flex-col gap-0.5">
          {recentViews.map((v) => (
            <li key={`${v.viewedAt.getTime()}-${v.device}-${v.browser}`}>
              <LocalTime iso={v.viewedAt.toISOString()} /> · {devices[v.device]}, {browsers[v.browser]}
              {v.views === 1 ? "" : ` · ${times(v.views)}`}
            </li>
          ))}
        </ul>
      )}
      {automatedViews === 0 ? null : <p>Also loaded {times(automatedViews)} by an app or a bot, for example a chat app making a preview of the link.</p>}
    </div>
  );
}

/** What the counts mean, once under a list of links. */
export function ShareLinkViewsNote() {
  return (
    <p className="text-sm leading-relaxed text-ink-muted">
      We count each time a link is opened, not how many people opened it, and your own visits count too. We only keep the time and the kind of device and browser, never who it was. If a
      link was opened more than you expected, turn it off: it stops working at once.
    </p>
  );
}
