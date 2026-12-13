// ESLint rule settings that keep app code off the database and buckets.
// Spread `dataAccessBoundary` into the flat config of every workspace that
// serves requests (apps/web, and workers/* when they're added). Data access
// goes through @storybook-studio/db/access, which calls the policy layer.
// (ESLint config modules need plain JavaScript, hence .mjs.)

const message =
  "Don't query D1 or R2 here. Call a data-access module from @storybook-studio/db/access; it checks can(actor, action, resource) and logs denials (CLAUDE.md).";

export const dataAccessBoundary = {
  rules: {
    "no-restricted-imports": [
      "error",
      {
        paths: [
          { name: "@storybook-studio/db/schema", message },
          { name: "@opennextjs/cloudflare", importNames: ["getCloudflareContext"], message },
          { name: "cloudflare:workers", importNames: ["env"], message },
        ],
        patterns: [
          { group: ["drizzle-orm", "drizzle-orm/*"], message },
          { group: ["@storybook-studio/db/src/*", "**/packages/db/src/*", "**/packages/db/src/**"], message },
        ],
      },
    ],
  },
};
