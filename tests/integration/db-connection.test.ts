import { describe, expect, it } from "vitest";
import { Client } from "pg";
import { testDb } from "./helpers";

describe("PostgreSQL", () => {
  it("is reachable with TEST_DATABASE_URL", async () => {
    const client = new Client({ connectionString: process.env.DATABASE_URL });
    await client.connect();
    const { rows } = await client.query<{ db: string; version: string }>(
      "select current_database() as db, current_setting('server_version') as version",
    );
    await client.end();
    expect(rows[0].db).toMatch(/_test$/);
    expect(Number.parseInt(rows[0].version, 10)).toBeGreaterThanOrEqual(15);
  });

  it("stores instants exactly (Prisma session in UTC, whatever the server time zone)", async () => {
    const db = testDb();
    const instant = new Date("2026-09-28T14:00:00.000Z"); // 08:00 in Mexico City
    const [row] = await db.$queryRaw<{ tz: string; same: boolean; back: Date }[]>`
      SELECT current_setting('TimeZone') AS tz,
             ${instant}::timestamptz = '2026-09-28T14:00:00Z'::timestamptz AS same,
             ${instant}::timestamptz AS back`;
    await db.$disconnect();
    expect(row).toEqual({ tz: "UTC", same: true, back: instant });
  });
});
