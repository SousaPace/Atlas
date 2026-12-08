import { execSync } from "node:child_process";
import { config } from "dotenv";
import { Client } from "pg";

config({ quiet: true });

/** Fresh schema + seed for every run, on the dedicated e2e database only. */
export default async function globalSetup() {
  const url = process.env.E2E_DATABASE_URL!;
  if (!/_e2e\b/.test(url))
    throw new Error("Refusing to reset a database whose name does not end in _e2e");
  const env = { ...process.env, DATABASE_URL: url, MIGRATE_DATABASE_URL: url };
  execSync("pnpm exec prisma migrate deploy", { env, stdio: "pipe" });
  const db = new Client({ connectionString: url });
  await db.connect();
  const { rows } = await db.query<{ tablename: string }>(
    "SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'",
  );
  await db.query(
    `TRUNCATE ${rows.map((r) => `"${r.tablename}"`).join(", ")} RESTART IDENTITY CASCADE`,
  );
  const seqs = await db.query<{ sequencename: string }>(
    "SELECT sequencename FROM pg_sequences WHERE schemaname = 'public'",
  );
  for (const q of seqs.rows) await db.query(`ALTER SEQUENCE "${q.sequencename}" RESTART WITH 1`);
  await db.end();
  execSync("pnpm exec tsx prisma/seed.ts", { env, stdio: "pipe" });
}
