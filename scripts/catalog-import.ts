/**
 * Bootstrap of the REAL catalog from bd_inicial_trazabilidad.xlsx (docs/DESIGN.md §12).
 *
 *   pnpm catalog:import <archivo.xlsx>            → DRY-RUN (default): validates and reports,
 *                                                   writes nothing
 *   pnpm catalog:import <archivo.xlsx> --apply    → writes (only with DATA_MODE=REAL and a
 *                                                   database that is not marked MOCK)
 *   --report <file.json>                          → also save the full report
 *
 * ATLAS never reads Excel at runtime: after this, PostgreSQL is the source of truth.
 */
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { userInfo } from "node:os";
import { basename } from "node:path";
import { config } from "dotenv";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../src/generated/prisma/client";
import { runCatalogImport, type ImportReport } from "../src/application/catalog-import/run";
import { readCatalogWorkbook } from "../src/application/catalog-import/source";

config({ quiet: true });

const args = process.argv.slice(2);
const file = args.find((a) => !a.startsWith("--") && args[args.indexOf(a) - 1] !== "--report");
const apply = args.includes("--apply");
const reportPath = args.includes("--report") ? args[args.indexOf("--report") + 1] : null;
if (!file) {
  console.error("Uso: pnpm catalog:import <archivo.xlsx> [--apply] [--report salida.json]");
  process.exit(2);
}

function print(r: ImportReport) {
  const line = (s = "") => console.log(s);
  line(
    `\n=== ${r.mode === "APPLY" ? "APPLY" : "DRY-RUN"} · ${r.sourceFile} (sha256 ${r.sha256.slice(0, 12)}…)`,
  );
  line(
    `Destino: DATA_MODE de la base = ${r.target.dbDataMode ?? "sin marca"}, ${r.target.products} productos, ${r.target.processes} procesos`,
  );
  line(
    `Fuente: ${r.source.parts} PN · ${r.source.processes} procesos · ${r.source.routeRows} filas de ruta`,
  );
  line(
    `Catálogo: ${r.desired.products} PN (${r.desired.productsReview} con DATA REVIEW) · ${r.desired.processes} procesos (${r.desired.processesReview} REVIEW) · ${r.desired.routes} rutas · ${r.desired.steps} pasos`,
  );
  line(
    `Plan: crear ${r.plan.productsToCreate} PN, ${r.plan.processesToCreate} procesos (+${r.plan.processesToFill} a completar), ${r.plan.routeVersionsToCreate} versiones de ruta con ${r.plan.routeStepsToCreate} pasos`,
  );
  line(
    `Sin cambios: ${r.plan.unchanged.products} PN, ${r.plan.unchanged.processes} procesos, ${r.plan.unchanged.routes} rutas`,
  );
  line(
    `ERRORES: ${r.errors.length} · WARNINGS: ${r.warnings.length} · DATA REVIEW: ${r.dataReview.length} · conflictos: ${r.conflicts.length}`,
  );
  for (const e of r.errors.slice(0, 20))
    line(`  ERROR ${e.code} [${e.sheet}] ${e.key}: ${e.detail}`);
  for (const w of r.warnings.slice(0, 20))
    line(`  WARNING ${w.code} [${w.sheet}] ${w.key}: ${w.detail}`);
  if (r.refusal)
    line(`${r.mode === "APPLY" ? "APPLY RECHAZADO" : "Un --apply sería rechazado"}: ${r.refusal}`);
  line(r.applied ? `Aplicado. catalog_import ${r.importId}` : "No se escribió nada.");
}

async function main() {
  const buffer = readFileSync(file!);
  const sha256 = createHash("sha256").update(buffer).digest("hex");
  const db = new PrismaClient({
    adapter: new PrismaPg({
      connectionString: process.env.DATABASE_URL!,
      options: "-c TimeZone=UTC",
    }),
  });
  try {
    const source = await readCatalogWorkbook(buffer);
    const report = await runCatalogImport(db, source, {
      apply,
      dataMode: process.env.DATA_MODE ?? "MOCK",
      runBy: `${userInfo().username}@catalog-import`,
      sourceFile: basename(file!),
      sha256,
    });
    print(report);
    if (reportPath) {
      writeFileSync(reportPath, JSON.stringify(report, null, 2));
      console.log(`Reporte completo: ${reportPath}`);
    }
    process.exitCode = report.errors.length ? 1 : apply && !report.applied ? 3 : 0;
  } finally {
    await db.$disconnect();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
