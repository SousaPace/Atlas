import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    // The domain is pure business logic: no framework, persistence or transport imports.
    files: ["src/domain/**/*.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            { group: ["react", "react-dom", "next", "next/*"], message: "Domain must not depend on UI/framework." },
            { group: ["@prisma/*", "pg", "@/generated/*"], message: "Domain must not depend on persistence." },
            { group: ["@/infrastructure/*", "@/application/*", "@/app/*", "@/ui/*"], message: "Domain is the innermost layer." },
          ],
        },
      ],
    },
  },
  globalIgnores([
    "src/generated/**",
    ".next/**",
    ".next-e2e/**",
    ".next-shot/**",
    "test-results/**",
    "playwright-report/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
  ]),
]);

export default eslintConfig;
