import { config } from "dotenv";
import { defineConfig, devices } from "@playwright/test";

config({ quiet: true });

const PORT = 3210;
const e2eUrl = process.env.E2E_DATABASE_URL;
if (!e2eUrl) throw new Error("E2E_DATABASE_URL is required for e2e tests");

/**
 * Browser tests against a production build, an isolated database (reseeded each run) and
 * two contexts: floor phone and admin laptop.
 */
export default defineConfig({
  testDir: "tests/e2e",
  globalSetup: "tests/e2e/global-setup.ts",
  fullyParallel: false,
  workers: 1, // tests share one seeded database
  timeout: 60_000,
  expect: { timeout: 15_000 },
  reporter: [["list"]],
  use: { baseURL: `http://localhost:${PORT}`, trace: "retain-on-failure" },
  projects: [
    { name: "phone", use: { ...devices["Pixel 5"] }, testIgnore: /laptop\./ },
    { name: "laptop", use: { ...devices["Desktop Chrome"] }, testMatch: /laptop\./ },
  ],
  webServer: {
    // Built beforehand by `pnpm test:e2e`; started directly with node so shutdown is clean.
    command: `node node_modules/next/dist/bin/next start --port ${PORT}`,
    url: `http://localhost:${PORT}/api/health`,
    timeout: 120_000,
    reuseExistingServer: false,
    env: { DATABASE_URL: e2eUrl, NEXT_DIST_DIR: ".next-e2e", DATA_MODE: "MOCK" },
  },
});
