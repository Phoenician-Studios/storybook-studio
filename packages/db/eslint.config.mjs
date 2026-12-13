import tseslint from "typescript-eslint";

// ESLint flat config needs a default export.
export default tseslint.config(
  { ignores: ["node_modules/**", ".wrangler/**", "migrations/**", ".drift-check/**"] },
  ...tseslint.configs.recommended,
  {
    rules: {
      "@typescript-eslint/no-explicit-any": "error",
      "@typescript-eslint/ban-ts-comment": [
        "error",
        { "ts-ignore": "allow-with-description", minimumDescriptionLength: 10 },
      ],
    },
  },
);
