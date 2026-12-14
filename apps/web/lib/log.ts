import { createLogger, errorName, type Logger } from "@storybook-studio/observability";

// The web app's server-side logger (SS-35). Every line is scrubbed of
// personal information, content and credentials before it reaches Workers
// Logs (packages/observability). Server code only: never import this into a
// client component. Log IDs, counts and error class names (`errorName`), and
// add `alert: true` when a person must act.

export const serverLog: Logger = createLogger(console, { worker: "web" });

export { errorName };
