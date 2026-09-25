import { config } from "dotenv";
config({ quiet: true });

// Integration tests must never touch the development database.
const testUrl = process.env.TEST_DATABASE_URL;
if (!testUrl) {
  throw new Error("TEST_DATABASE_URL is required for integration tests");
}
if (testUrl === process.env.DATABASE_URL) {
  throw new Error("TEST_DATABASE_URL must differ from DATABASE_URL");
}
process.env.DATABASE_URL = testUrl;
