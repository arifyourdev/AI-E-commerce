// ESLint flat config. Besides TypeScript checks, it enforces the
// architecture's rules (docs/02-system-architecture.md §4 and §12).
import js from "@eslint/js";
import tseslint from "typescript-eslint";

export default tseslint.config(
  {
    ignores: ["**/node_modules/**", "**/dist/**", "**/coverage/**", "apps/api/src/generated/**", "**/.next/**", "**/next-env.d.ts"],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ["**/*.ts"],
    rules: {
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_", varsIgnorePattern: "^_" }],
      "@typescript-eslint/consistent-type-imports": "error",
      // SQL injection prevention: only tagged-template raw queries are allowed,
      // because Prisma turns their ${values} into bind parameters.
      "no-restricted-properties": [
        "error",
        { property: "$queryRawUnsafe", message: "Use the $queryRaw`...` tagged template (parameterised)." },
        { property: "$executeRawUnsafe", message: "Use the $executeRaw`...` tagged template (parameterised)." },
      ],
    },
  },
  {
    // Module boundaries: a feature module may import another module only
    // through its public index.ts, never its internal files.
    files: ["apps/api/src/modules/**/*.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["../*/*.js", "!../*/index.js"],
              message: "Import another module only through its index.ts (public interface).",
            },
            {
              group: ["**/generated/prisma/**"],
              message: "Only repositories may use Prisma: import it in a *.repository.ts file.",
            },
          ],
        },
      ],
    },
  },
  {
    // Repositories are the one place (with common/db) allowed to touch Prisma.
    files: ["apps/api/src/modules/**/*.repository.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["../*/*.js", "!../*/index.js"],
              message: "Import another module only through its index.ts (public interface).",
            },
          ],
        },
      ],
    },
  },
);
