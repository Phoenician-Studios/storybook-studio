import { staffAuthPeriods } from "@storybook-studio/policy";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { APIError, createAuthMiddleware, getSessionFromCtx, isAPIError } from "better-auth/api";
import { captcha } from "better-auth/plugins/captcha";
import { twoFactor } from "better-auth/plugins/two-factor";
import { eq } from "drizzle-orm";
import { staffAuthAccount, staffAuthSession, staffAuthVerification, staffTwoFactor, staffUser } from "../../schema";
import type { Database } from "../db";
import type { StaffAuthConfig } from "./config";
import { lockoutRecorded, recentStaffFailures, recordStaffAuthEvent, type StaffSecondFactorMethod } from "./events";
import { hashRecoveryCode } from "./recoveryCodes";

// Staff sign-in (SS-171): a second Better Auth instance, apart from parent
// auth in every way: its own tables (staff_*), its own secret
// (STAFF_AUTH_SECRET), its own cookie name and path (/admin), its own base
// path. A parent cookie is never read here and a staff cookie never by
// parent auth: the names differ, the signing keys differ and the session
// tables differ.
//
// Sign-in is email and password, Turnstile, then a TOTP code (or a one-time
// recovery code) from Better Auth's two-factor plugin. There is no sign-up:
// accounts come from the operator CLI and enrollment (./accounts.ts,
// ./enrollment.ts). Like parent auth, this runs before there is an actor, so
// it can't go through can(); it is confined to this directory and the staff
// tables. See docs/staff-auth.md.

/** Where the staff auth routes are mounted in the web app. */
export const staffAuthBasePath = "/admin/api/auth";

/** The staff cookies' path: sent to the admin surface only, never to parent or kid pages. */
export const staffCookiePath = "/admin";

/** Staff sessions: 12 hours, never extended. */
export const staffSessionTtlSeconds = staffAuthPeriods.sessionHours * 60 * 60;

/** Shortest staff password. NIST SP 800-63B-4 asks 15 for a password used alone; we ask it even with TOTP. */
export const staffMinPasswordLength = 15;

/** The staff cookie's name prefix, per environment and distinct from the parent one (`storybook-<env>`). */
export function staffCookiePrefixFor(appEnv: StaffAuthConfig["appEnv"]): string {
  return `storybook-${appEnv}-staff`;
}

/** The only Better Auth endpoints the web app forwards (apps/web/app/admin/api/auth). Everything else is 404. */
export const staffAuthPaths = ["/sign-in/email", "/two-factor/verify-totp", "/two-factor/verify-backup-code", "/sign-out"] as const;

const signInPath = "/sign-in/email";
const secondFactorPaths: Readonly<Record<string, StaffSecondFactorMethod>> = {
  "/two-factor/verify-totp": "totp",
  "/two-factor/verify-backup-code": "recovery_code",
};

// Endpoints the plugins and core ship that staff never use. The web route
// allowlists the paths above as well; this is the second lock.
const disabledPaths = [
  "/sign-up/email",
  "/update-user",
  "/delete-user",
  "/delete-user/callback",
  "/change-email",
  "/change-password",
  "/set-password",
  "/sign-in/social",
  "/link-social",
  "/unlink-account",
  "/list-accounts",
  "/account-info",
  "/refresh-token",
  "/get-access-token",
  "/request-password-reset",
  "/reset-password",
  "/reset-password/:token",
  "/send-verification-email",
  "/verify-email",
  "/list-sessions",
  "/revoke-session",
  "/revoke-sessions",
  "/revoke-other-sessions",
  "/update-session",
  "/two-factor/enable",
  "/two-factor/disable",
  "/two-factor/get-totp-uri",
  "/two-factor/send-otp",
  "/two-factor/verify-otp",
  "/two-factor/generate-backup-codes",
  "/two-factor/view-backup-codes",
];

interface StaffRow {
  readonly id: string;
  readonly handle: string;
  readonly role: string;
  readonly twoFactorEnabled: boolean;
  readonly disabledAt: Date | null;
}

async function staffByEmail(db: Database, email: unknown): Promise<StaffRow | null> {
  if (typeof email !== "string") return null;
  const [row] = await db
    .select({ id: staffUser.id, handle: staffUser.handle, role: staffUser.role, twoFactorEnabled: staffUser.twoFactorEnabled, disabledAt: staffUser.disabledAt })
    .from(staffUser)
    .where(eq(staffUser.email, email.trim().toLowerCase()));
  return row ?? null;
}

async function staffById(db: Database, id: string): Promise<StaffRow | null> {
  const [row] = await db
    .select({ id: staffUser.id, handle: staffUser.handle, role: staffUser.role, twoFactorEnabled: staffUser.twoFactorEnabled, disabledAt: staffUser.disabledAt })
    .from(staffUser)
    .where(eq(staffUser.id, id));
  return row ?? null;
}

/** May this account sign in at all: an admin, enrolled (password and TOTP), not disabled. */
function canSignIn(row: StaffRow | null): boolean {
  return row !== null && row.role === "admin" && row.twoFactorEnabled && row.disabledAt === null;
}

function invalidCredentials(): never {
  // The same answer as a wrong password, so the form can't tell whether an email has an account.
  throw APIError.from("UNAUTHORIZED", { message: "Invalid email or password", code: "INVALID_EMAIL_OR_PASSWORD" });
}

function lockedOut(): never {
  throw APIError.from("TOO_MANY_REQUESTS", { message: "Too many attempts. Try again later.", code: "STAFF_LOCKED_OUT" });
}

/**
 * Builds the Better Auth instance for staff, for one request's environment.
 * Pure configuration: nothing is read from globals or `process.env`.
 */
export function createStaffAuth(db: Database, config: StaffAuthConfig) {
  const secure = config.appEnv !== "local";
  // Per request: the staff member a hook resolved, for the after hooks.
  const pending = new WeakMap<object, StaffRow | null>();

  /** Lock the account after too many failures in the window: one `locked_out` event, then 429 until the window passes. */
  async function assertNotLocked(row: StaffRow): Promise<void> {
    if ((await recentStaffFailures(db, row.id)) < staffAuthPeriods.maxFailedAttempts) return;
    if (!(await lockoutRecorded(db, row.id))) {
      await recordStaffAuthEvent(db, { kind: "locked_out", staffUserId: row.id, staffHandle: row.handle });
    }
    lockedOut();
  }

  return betterAuth({
    appName: "Storybook Studio staff",
    baseURL: config.baseURL,
    basePath: staffAuthBasePath,
    secret: config.secret,
    trustedOrigins: [config.baseURL],
    disabledPaths,
    telemetry: { enabled: false },
    database: drizzleAdapter(db, {
      provider: "sqlite",
      schema: {
        user: staffUser,
        session: staffAuthSession,
        account: staffAuthAccount,
        verification: staffAuthVerification,
        twoFactor: staffTwoFactor,
      },
    }),
    user: {
      modelName: "user",
      additionalFields: {
        handle: { type: "string", required: false, input: false },
        role: { type: "string", required: false, input: false },
      },
    },
    session: {
      fields: { userId: "staffUserId" },
      expiresIn: staffSessionTtlSeconds,
      // Short sessions: never extended, a new sign-in after 12 hours.
      disableSessionRefresh: true,
      cookieCache: { enabled: false },
    },
    account: {
      fields: { userId: "staffUserId" },
      accountLinking: { enabled: false },
    },
    emailAndPassword: {
      enabled: true,
      // No staff sign-up through the app (acceptance criterion).
      disableSignUp: true,
      requireEmailVerification: false,
      autoSignIn: false,
      minPasswordLength: staffMinPasswordLength,
      maxPasswordLength: 128,
    },
    databaseHooks: {
      session: {
        create: {
          // A session only for an enrolled, enabled admin; never the IP address or user agent.
          before: async (session) => {
            if (!canSignIn(await staffById(db, session.userId))) return false;
            return { data: { ...session, ipAddress: null, userAgent: null } };
          },
        },
      },
    },
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        if (ctx.path === signInPath) {
          const row = await staffByEmail(db, (ctx.body as { email?: unknown } | undefined)?.email);
          pending.set(ctx.context, row);
          if (row === null) return;
          await assertNotLocked(row);
          // A disabled or unenrolled account looks like a wrong password, after the lockout check.
          if (!canSignIn(row)) {
            await recordStaffAuthEvent(db, { kind: "password_failed", staffUserId: row.id, staffHandle: row.handle });
            invalidCredentials();
          }
          return;
        }
        const method = secondFactorPaths[ctx.path];
        if (method) {
          // Who this challenge is for, from Better Auth's signed two-factor cookie.
          const cookie = ctx.context.createAuthCookie("two_factor");
          const challenge = await ctx.getSignedCookie(cookie.name, ctx.context.secret);
          const verification = challenge ? await ctx.context.internalAdapter.findVerificationValue(challenge) : null;
          const row = verification ? await staffById(db, verification.value) : null;
          pending.set(ctx.context, row);
          if (row !== null) await assertNotLocked(row);
          const body = (ctx.body ?? {}) as Record<string, unknown>;
          // No "trust this device": every staff sign-in asks for the second factor.
          const changed: Record<string, unknown> = { ...body, trustDevice: false };
          // Recovery codes are stored hashed; compare hashes (./recoveryCodes.ts).
          if (method === "recovery_code" && typeof body.code === "string") changed.code = await hashRecoveryCode(config.secret, body.code);
          return { context: { body: changed } };
        }
        if (ctx.path === "/sign-out") {
          const session = await getSessionFromCtx(ctx).catch(() => null);
          pending.set(ctx.context, session ? await staffById(db, session.user.id) : null);
        }
      }),
      after: createAuthMiddleware(async (ctx) => {
        const row = pending.get(ctx.context) ?? null;
        const failed = isAPIError(ctx.context.returned);
        if (ctx.path === signInPath) {
          // A wrong password for a known account. Unknown emails leave no row: the typed email isn't kept.
          if (failed && row !== null) await recordStaffAuthEvent(db, { kind: "password_failed", staffUserId: row.id, staffHandle: row.handle });
          return;
        }
        const method = secondFactorPaths[ctx.path];
        if (method && row !== null) {
          if (failed) {
            await recordStaffAuthEvent(db, { kind: "second_factor_failed", staffUserId: row.id, staffHandle: row.handle, method });
          } else {
            await recordStaffAuthEvent(db, { kind: "sign_in", staffUserId: row.id, staffHandle: row.handle, method });
            await db.update(staffUser).set({ lastSignedInAt: new Date() }).where(eq(staffUser.id, row.id));
          }
          return;
        }
        if (ctx.path === "/sign-out" && row !== null && !failed) {
          await recordStaffAuthEvent(db, { kind: "sign_out", staffUserId: row.id, staffHandle: row.handle });
        }
      }),
    },
    rateLimit: {
      enabled: true,
      window: 60,
      max: 20,
      customRules: {
        "/sign-in/email": { window: 60, max: 5 },
        "/two-factor/verify-totp": { window: 60, max: 5 },
        "/two-factor/verify-backup-code": { window: 60, max: 5 },
      },
    },
    advanced: {
      useSecureCookies: secure,
      cookiePrefix: staffCookiePrefixFor(config.appEnv),
      defaultCookieAttributes: { httpOnly: true, sameSite: "strict", secure, path: staffCookiePath },
      crossSubDomainCookies: { enabled: false },
      disableOriginCheck: false,
      disableCSRFCheck: false,
      // Cloudflare sets this; clients can't. Used by the in-memory rate limiter only, never stored.
      ipAddress: { ipAddressHeaders: ["cf-connecting-ip"] },
      database: { generateId: () => crypto.randomUUID() },
    },
    logger: {
      level: "warn",
      log: (level, message) => {
        if (level === "warn" || level === "error") config.log?.(level, message);
      },
    },
    plugins: [
      twoFactor({
        issuer: `Storybook Studio staff (${config.appEnv})`,
        // The second-factor step must be finished within 10 minutes.
        twoFactorCookieMaxAge: staffAuthPeriods.challengeMinutes * 60,
        // Recovery codes are hashed before they reach the plugin (hooks above),
        // so it stores and compares hashes as they are.
        backupCodeOptions: {
          storeBackupCodes: { encrypt: async (value: string) => value, decrypt: async (value: string) => value },
        },
        accountLockout: {
          enabled: true,
          maxFailedAttempts: staffAuthPeriods.maxFailedAttempts,
          durationSeconds: staffAuthPeriods.failedAttemptWindowMinutes * 60,
        },
        schema: { twoFactor: { fields: { userId: "staffUserId" } } },
      }),
      captcha({
        provider: "cloudflare-turnstile",
        secretKey: config.turnstileSecretKey,
        endpoints: [signInPath],
        ...(config.turnstileAllowedHostnames.length > 0 ? { allowedHostnames: [...config.turnstileAllowedHostnames] } : {}),
      }),
    ],
  });
}

export type StaffAuth = ReturnType<typeof createStaffAuth>;
