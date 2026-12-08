/**
 * Runs a command with DATABASE_URL pointed at TEST_DATABASE_URL.
 * Usage: tsx scripts/with-test-db.ts prisma migrate deploy
 */
import { config } from "dotenv";
config({ quiet: true });
import { spawnSync } from "node:child_process";

const testUrl = process.env.TEST_DATABASE_URL;
if (!testUrl) {
  console.error("TEST_DATABASE_URL is not set");
  process.exit(1);
}
const [cmd, ...args] = process.argv.slice(2);
if (!cmd) {
  console.error("Usage: tsx scripts/with-test-db.ts <command> [...args]");
  process.exit(1);
}
const result = spawnSync(cmd, args, {
  stdio: "inherit",
  // Both set: prisma.config prefers MIGRATE_DATABASE_URL, and dotenv would refill it from .env.
  env: { ...process.env, DATABASE_URL: testUrl, MIGRATE_DATABASE_URL: testUrl },
  shell: process.platform === "win32",
});
process.exit(result.status ?? 1);
