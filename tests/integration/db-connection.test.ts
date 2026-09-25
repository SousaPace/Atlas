import { describe, expect, it } from "vitest";
import { Client } from "pg";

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
});
