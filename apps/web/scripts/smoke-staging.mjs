// Smoke check for staging behind Cloudflare Access (SS-162, SS-195).
//
// Staging is on its custom domain, and a Cloudflare Access application lets
// in only members of the Storybook Studio team Access group. This script
// checks, without any Access login, that every path it tries is stopped at
// the Access login and never reaches the Worker. It exits non-zero if any
// path answers with anything but a redirect to the Access login.
//
// Run it from the repo root: `npm run smoke:staging`. CI runs it after every
// staging deploy (.github/workflows/deploy.yml). It sends no credentials and
// reads no secrets. Override the URL with STAGING_URL if it ever changes.
//
// What it can't check: what a signed-in team member sees. That needs a
// person signing in through Access; see docs/environments.md.

const baseUrl = process.env.STAGING_URL ?? "https://staging.storybookstudio.digital";

// The pages, the auth API and the media route: none of them may answer
// without an Access login.
const paths = ["/", "/sign-up", "/sign-in", "/api/auth/get-session", "/family", "/admin/review", "/media/smoke-check"];

/** True when a Location header points at the Access login (the team domain or Access's own path). */
function isAccessLogin(location, requestUrl) {
  if (!location) return false;
  const target = new URL(location, requestUrl);
  return target.hostname.endsWith(".cloudflareaccess.com") || target.pathname.startsWith("/cdn-cgi/access/");
}

// Right after a deploy the hostname can take a while to answer (a new
// custom domain waits for its certificate). A response that is neither a
// success nor an Access redirect (a 404 or 5xx from Cloudflare, a network
// error) is retried for up to three minutes. A success
// (2xx) is never retried: it means the Worker answered a stranger.
const attempts = 18;
const retryDelayMs = 10_000;

/** One request: "blocked", "public" (the Worker answered) or "unclear" (retry). */
async function check(url) {
  try {
    const response = await fetch(url, { method: "GET", redirect: "manual", headers: { "user-agent": "storybook-studio-smoke-check" } });
    const location = response.headers.get("location");
    const where = location ? new URL(location, url).host : "no redirect";
    const detail = `${response.status} (${where})`;
    if (response.status >= 300 && response.status < 400 && isAccessLogin(location, url)) return { result: "blocked", detail };
    if (response.status >= 200 && response.status < 300) return { result: "public", detail };
    return { result: "unclear", detail };
  } catch (error) {
    return { result: "unclear", detail: `request failed: ${error instanceof Error ? error.message : String(error)}` };
  }
}

let failures = 0;

for (const path of paths) {
  const url = new URL(path, baseUrl);
  let outcome = await check(url);
  for (let attempt = 2; outcome.result === "unclear" && attempt <= attempts; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
    outcome = await check(url);
  }
  if (outcome.result !== "blocked") failures += 1;
  console.log(`${outcome.result === "blocked" ? "ok  " : "FAIL"} ${path} -> ${outcome.detail}`);
}

if (failures > 0) {
  console.error(`${failures} of ${paths.length} paths were not stopped by Cloudflare Access. Staging may be public: check the Access application now.`);
  process.exit(1);
}

console.log(`All ${paths.length} paths redirect to the Access login without a session.`);
