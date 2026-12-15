/**
 * Import of Argos' FG/WIP warehouse backup (warehouse_box-*.json) into Atlas (docs/WAREHOUSE.md).
 *
 *   pnpm warehouse:import <respaldo.json>           → DRY-RUN (default): validates, reports, and
 *                                                     writes nothing
 *   pnpm warehouse:import <respaldo.json> --apply   → writes; can run again without duplicating
 *
 * The sha256 of the JSON must match the `.sha256` file next to it (Argos writes both).
 * Prints the reconciliation figures of the source and of Atlas after the run.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { basename } from "node:path";
import { config } from "dotenv";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../src/generated/prisma/client";
import { boxData } from "../src/application/warehouse";
import {
  argosBackupSchema,
  argosRowData,
  argosRowSchema,
  importArgosWarehouse,
  reconciliation,
} from "../src/application/warehouse-import";

config({ quiet: true });

const args = process.argv.slice(2);
const file = args.find((a) => !a.startsWith("--"));
const apply = args.includes("--apply");
if (!file) {
  console.error("Uso: pnpm warehouse:import <warehouse_box-….json> [--apply]");
  process.exit(2);
}

const bytes = readFileSync(file);
const sha256 = createHash("sha256").update(bytes).digest("hex");
const shaFile = file.replace(/\.json$/, ".sha256");
if (!existsSync(shaFile)) {
  console.error(`Falta ${shaFile}: sin él no se puede comprobar el respaldo.`);
  process.exit(1);
}
const expected = readFileSync(shaFile, "utf8")
  .split("\n")
  .find((l) => l.includes(basename(file)))
  ?.split(/\s+/)[0];
if (expected !== sha256) {
  console.error(`sha256 no coincide: archivo ${sha256}, esperado ${expected ?? "(no listado)"}.`);
  process.exit(1);
}

const backup = argosBackupSchema.parse(JSON.parse(bytes.toString("utf8")));
const url = process.env.DATABASE_URL;
if (!url) throw new Error("DATABASE_URL is not set");
const db = new PrismaClient({
  adapter: new PrismaPg({ connectionString: url, options: "-c TimeZone=UTC" }),
});

async function main() {
  const dbName = new URL(url!).pathname.slice(1);
  console.log(`\n=== ${apply ? "APPLY" : "DRY-RUN"} · ${basename(file!)} (sha256 ${sha256.slice(0, 12)}… ✓)`);
  console.log(`Respaldo de ARGOS tomado ${backup.takenAt} · ${backup.rows.length} filas · BD destino ${dbName}`);

  const r = await importArgosWarehouse(db, backup.rows, {
    apply,
    source: `${basename(file!)} sha256 ${sha256.slice(0, 12)}`,
  });
  console.log(
    `Plan: crear ${r.created} · actualizar ${r.updated} · sin cambios ${r.unchanged}${apply ? " (aplicado)" : " (nada escrito)"}`,
  );
  if (r.unknownPlaces.length)
    console.log(`⚠ ${r.unknownPlaces.length} filas con lugar fuera del plano:`, r.unknownPlaces.slice(0, 10));

  const source = backup.rows
    .map((x) => argosRowSchema.parse(x))
    .filter((x) => !x.removed_at)
    .map(argosRowData);
  const atlas = (
    await db.warehouseBox.findMany({ where: { removedAt: null, legacyArgosId: { not: null } } })
  ).map(boxData);
  const a = reconciliation(source);
  const b = reconciliation(atlas);
  console.log("\nConciliación (cajas activas)          ARGOS      ATLAS");
  for (const k of Object.keys(a) as (keyof typeof a)[]) {
    if (k === "byRackSideKind") continue;
    const mark = a[k] === b[k] ? "✓" : "✗";
    console.log(`  ${k.padEnd(30)} ${String(a[k]).padStart(9)} ${String(b[k]).padStart(10)} ${mark}`);
  }
  const keys = [...new Set([...Object.keys(a.byRackSideKind), ...Object.keys(b.byRackSideKind)])].sort();
  console.log("  por rack·lado·tipo:");
  for (const k of keys) {
    const x = a.byRackSideKind[k] ?? 0;
    const y = b.byRackSideKind[k] ?? 0;
    console.log(`    ${k.padEnd(28)} ${String(x).padStart(9)} ${String(y).padStart(10)} ${x === y ? "✓" : "✗"}`);
  }
  if (!apply) console.log("\n(DRY-RUN: la columna ATLAS es lo que ya hay en la BD, antes de este import.)");
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());
