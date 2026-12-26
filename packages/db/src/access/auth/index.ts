// Parent sign-up and sign-in (SS-60). See ./parentAuth.ts and docs/auth.md.
export { appEnvs, AuthNotConfiguredError, parseGoogleSignIn, parseParentAuthConfig, type AppEnv, type GoogleSignInConfig, type ParentAuthConfig } from "./config";
export { verificationEmail, type EmailSender, type OutgoingEmail } from "./email";
export {
  authBasePath,
  cookiePrefixFor,
  createParentAuth,
  minPasswordLength,
  sessionTtlSeconds,
  verificationTtlSeconds,
  type ParentAuth,
} from "./parentAuth";
export { endChildSession, getChildActor, getKidModeState, getParentActor, getSessionActors, startKidMode, type KidModeState, type SessionActors } from "./session";
