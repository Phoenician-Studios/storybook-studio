import { betterAuth } from "better-auth";
import { eq } from "drizzle-orm";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { captcha } from "better-auth/plugins/captcha";
import { authAccount, authSession, authVerification, childSession, family, parentUser } from "../../schema";
import type { Database } from "../db";
import type { ParentAuthConfig } from "./config";
import { trackedSender } from "../emailContacts";
import { verificationEmail } from "./email";

// Parent sign-up and sign-in (SS-60): Better Auth on D1, parents only
// (product plan §2, §7). Children never get an account here; they sign in by
// PIN or picture password under a parent's session (a later ticket).
//
// Better Auth is the session layer: it runs before there is an actor, so it
// can't go through can(actor, ...). It is confined to this module and to its
// own tables (parent_user, auth_session, auth_account, auth_verification),
// plus creating the new parent's empty family row at sign-up and the kid-mode
// row that locks a Google session (SS-213, databaseHooks below). Everything
// else reads the verified actor from getParentActor (./session.ts) and goes
// through the policy layer as usual.

/** Where the auth routes are mounted in the web app. */
export const authBasePath = "/api/auth";

/** How long a verification link works. */
export const verificationTtlSeconds = 60 * 60;

/** Sessions last 7 days and are extended at most once a day while in use. */
export const sessionTtlSeconds = 60 * 60 * 24 * 7;

/** Shortest password we accept. Longer passphrases are encouraged in the UI. */
export const minPasswordLength = 12;

/**
 * The session cookie's name prefix, one per environment, so a cookie from one
 * environment is never sent to or accepted by another on a shared host.
 */
export function cookiePrefixFor(appEnv: ParentAuthConfig["appEnv"]): string {
  return `storybook-${appEnv}`;
}

// Endpoints Better Auth ships that this product doesn't offer. Turning them
// off keeps the surface to sign-up, sign-in, sign-out, sessions and email
// verification. Profile photos (`image`) and account deletion get their own
// flows (the privacy dashboard), with consent and retention attached.
const disabledPaths = [
  "/update-user",
  "/delete-user",
  "/delete-user/callback",
  "/change-email",
  "/link-social",
  "/unlink-account",
  "/list-accounts",
  "/account-info",
  "/refresh-token",
  "/get-access-token",
  "/request-password-reset",
  "/reset-password",
  "/reset-password/:token",
];

/** Starts a Google sign-in (SS-213). Disabled where no Google client is configured. */
const socialSignInPath = "/sign-in/social";

/** Where Google sends the parent back to. Better Auth names the endpoint by its route pattern. */
const socialCallbackPrefix = "/callback/";

/**
 * Builds the Better Auth instance for one request's environment. Pure
 * configuration: nothing is read from globals or `process.env`.
 */
export function createParentAuth(db: Database, config: ParentAuthConfig) {
  const secure = config.appEnv !== "local";
  // SS-180: a Plunk recipient is recorded in email_contact before the send, so its contact can be deleted later.
  const email = trackedSender(db, config.email);
  return betterAuth({
    appName: "Storybook Studio",
    baseURL: config.baseURL,
    basePath: authBasePath,
    secret: config.secret,
    trustedOrigins: [config.baseURL],
    disabledPaths: config.google ? disabledPaths : [...disabledPaths, socialSignInPath],
    // A Google sign-in that fails before its own return address is known comes back here.
    onAPIError: { errorURL: `${config.baseURL}/sign-in` },
    // No usage data leaves the Worker.
    telemetry: { enabled: false },
    database: drizzleAdapter(db, {
      provider: "sqlite",
      schema: { user: parentUser, session: authSession, account: authAccount, verification: authVerification },
    }),
    user: {
      modelName: "user",
      additionalFields: {
        // Set by the server at sign-up (see databaseHooks), never by the
        // client. Not "required" for Better Auth's input check, because the
        // hook fills it in; the column itself is NOT NULL.
        familyId: { type: "string", required: false, input: false },
        role: { type: "string", required: false, input: false, defaultValue: "owner" },
      },
    },
    session: {
      fields: { userId: "parentUserId" },
      expiresIn: sessionTtlSeconds,
      updateAge: 60 * 60 * 24,
    },
    account: {
      fields: { userId: "parentUserId" },
      // A Google sign-in never attaches itself to an account made with a
      // password, even for the same email: the parent signs in the way they
      // signed up.
      accountLinking: { enabled: false },
      updateAccountOnSignIn: false,
    },
    ...(config.google
      ? {
          socialProviders: {
            google: {
              clientId: config.google.clientId,
              clientSecret: config.google.clientSecret,
              // Shared family devices: always ask which Google account.
              prompt: "select_account" as const,
              includeGrantedScopes: false,
              // Only the redirect flow, never an ID token posted by the client.
              disableIdTokenSignIn: true,
              // As for a password account: no session until the email is verified.
              requireEmailVerification: true,
            },
          },
        }
      : {}),
    emailAndPassword: {
      enabled: true,
      // Acceptance criterion: no usable account until the email is verified.
      requireEmailVerification: true,
      autoSignIn: false,
      minPasswordLength,
      maxPasswordLength: 128,
    },
    emailVerification: {
      sendOnSignUp: true,
      // An unverified parent who tries to sign in gets a fresh link.
      sendOnSignIn: true,
      autoSignInAfterVerification: true,
      expiresIn: verificationTtlSeconds,
      sendVerificationEmail: async ({ user, url }) => {
        await email.send(verificationEmail(user.email, url));
      },
    },
    databaseHooks: {
      user: {
        create: {
          // Every parent account owns a family. Create its (empty) family row
          // first: parent_user.family_id is NOT NULL. Nothing about a child
          // is collected here; child profiles need consent first (SS-61).
          before: async (user) => {
            const [row] = await db.insert(family).values({}).returning({ id: family.id });
            if (!row) throw new Error("Family insert returned no row");
            return { data: { ...user, image: null, familyId: row.id, role: "owner" } };
          },
        },
        update: {
          // No profile photos: `image` stays NULL whatever an update carries.
          before: async (user) => ({ data: { ...user, image: null } }),
        },
      },
      account: {
        create: {
          // Google is asked who the parent is, once. We never call it for
          // them afterwards, so none of its tokens are kept.
          before: async (account) => ({
            data: {
              ...account,
              accessToken: null,
              refreshToken: null,
              idToken: null,
              accessTokenExpiresAt: null,
              refreshTokenExpiresAt: null,
              scope: null,
            },
          }),
        },
      },
      session: {
        create: {
          // Data minimization: don't keep the parent's IP address or user agent.
          before: async (session) => ({ data: { ...session, ipAddress: null, userAgent: null } }),
          // A new session is a grown-up sign-in: the inactive-account
          // retention rule counts 24 months from the latest one (SS-115).
          after: async (session, context) => {
            // SS-213: on a shared device where the parent's Google account is
            // still signed in, "Continue with Google" needs no password, so a
            // child could sign out of kid mode and straight back in as the
            // parent. Once a grown-up PIN is set, a Google session therefore
            // starts in kid mode: the PIN opens the parent area.
            if (context?.path?.startsWith(socialCallbackPrefix)) {
              const [parent] = await db
                .select({ familyId: parentUser.familyId, pinHash: parentUser.grownUpPinHash })
                .from(parentUser)
                .where(eq(parentUser.id, session.userId));
              if (!parent) throw new Error("Session created for a missing parent");
              if (parent.pinHash !== null) {
                await db.insert(childSession).values({ authSessionId: session.id, familyId: parent.familyId });
              }
            }
            await db.update(parentUser).set({ lastSignedInAt: new Date() }).where(eq(parentUser.id, session.userId));
          },
        },
      },
    },
    rateLimit: {
      enabled: true,
      window: 60,
      max: 30,
      customRules: {
        "/sign-up/email": { window: 60, max: 5 },
        "/sign-in/email": { window: 60, max: 10 },
        [socialSignInPath]: { window: 60, max: 10 },
        "/send-verification-email": { window: 60, max: 3 },
      },
    },
    advanced: {
      useSecureCookies: secure,
      cookiePrefix: cookiePrefixFor(config.appEnv),
      // HTTP-only, SameSite=Lax, host-only (no Domain attribute), Secure
      // outside local development.
      defaultCookieAttributes: { httpOnly: true, sameSite: "lax", secure, path: "/" },
      crossSubDomainCookies: { enabled: false },
      // Explicit, so the origin and CSRF checks stay on everywhere, tests included.
      disableOriginCheck: false,
      disableCSRFCheck: false,
      database: { generateId: () => crypto.randomUUID() },
    },
    logger: {
      level: "warn",
      // Better Auth's messages can include an email address; the app's logger
      // scrubs them (SS-35). Only warnings and errors are passed on.
      log: (level, message) => {
        if (level === "warn" || level === "error") config.log?.(level, message);
      },
    },
    plugins: [
      // Acceptance criterion: Turnstile on sign-up and sign-in. The browser
      // sends the widget's token in the x-captcha-response header; Better
      // Auth checks it with Cloudflare's siteverify before the endpoint runs.
      captcha({
        provider: "cloudflare-turnstile",
        secretKey: config.turnstileSecretKey,
        endpoints: ["/sign-up/email", "/sign-in/email", socialSignInPath, "/send-verification-email"],
        ...(config.turnstileAllowedHostnames.length > 0 ? { allowedHostnames: [...config.turnstileAllowedHostnames] } : {}),
      }),
    ],
  });
}

export type ParentAuth = ReturnType<typeof createParentAuth>;
