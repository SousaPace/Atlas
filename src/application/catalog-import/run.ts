import type { PrismaClient } from "@/generated/prisma/client";
import type { Tx } from "@/infrastructure/db/types";
import { analyzeCatalog, type Issue } from "./analyze";
import { planImport, planIsEmpty, type ImportPlan } from "./plan";
import type { SourceCatalog } from "./source";

export type ImportOptions = {
  apply: boolean;
  /** Environment DATA_MODE of the process running the import. */
  dataMode: string;
  runBy: string;
  sourceFile: string;
  sha256: string;
  now?: Date;
};

export type ImportReport = {
  mode: "DRY_RUN" | "APPLY";
  sourceFile: string;
  sha256: string;
  target: { dbDataMode: string | null; products: number; processes: number };
  /** Why APPLY is (or would be) refused; null = allowed. */
  refusal: string | null;
  applied: boolean;
  importId: string | null;
  source: { parts: number; processes: number; routeRows: number };
  desired: {
    products: number;
    productsReview: number;
    processes: number;
    processesReview: number;
    routes: number;
    steps: number;
  };
  plan: ImportPlan["counts"] & { unchanged: ImportPlan["unchanged"] };
  conflicts: string[];
  errors: Issue[];
  warnings: Issue[];
  dataReview: Issue[];
};

/** B6: never mix simulated and real catalogs. */
async function applyRefusal(db: PrismaClient | Tx, opts: ImportOptions) {
  const marker = await db.systemConfig.findUnique({ where: { key: "dataMode" } });
  const dbMode = typeof marker?.value === "string" ? marker.value : null;
  const [products, processes] = await Promise.all([db.product.count(), db.process.count()]);
  let refusal: string | null = null;
  if (opts.dataMode !== "REAL")
    refusal = `El entorno tiene DATA_MODE=${opts.dataMode}: el catálogo real solo se importa con DATA_MODE=REAL.`;
  else if (dbMode === "MOCK")
    refusal = "La base está marcada como DATOS SIMULADOS (MOCK): usa la base de datos reales.";
  else if (dbMode === null && (products > 0 || processes > 0))
    refusal =
      "La base no está marcada y ya tiene productos/procesos: no se puede saber si son simulados.";
  return { refusal, target: { dbDataMode: dbMode, products, processes } };
}

export async function runCatalogImport(
  db: PrismaClient,
  source: SourceCatalog,
  opts: ImportOptions,
): Promise<ImportReport> {
  const startedAt = opts.now ?? new Date();
  const analysis = analyzeCatalog(source);
  const errors = analysis.issues.filter((i) => i.level === "ERROR");
  const warnings = analysis.issues.filter((i) => i.level === "WARNING");
  const dataReview = analysis.issues.filter((i) => i.level === "DATA_REVIEW");
  const { refusal: modeRefusal, target } = await applyRefusal(db, opts);
  const refusal = errors.length
    ? `El archivo tiene ${errors.length} error(es): no se importa nada.`
    : modeRefusal;

  const report = (plan: ImportPlan, applied: boolean, importId: string | null): ImportReport => ({
    mode: opts.apply ? "APPLY" : "DRY_RUN",
    sourceFile: opts.sourceFile,
    sha256: opts.sha256,
    target,
    refusal,
    applied,
    importId,
    source: {
      parts: source.parts.length,
      processes: source.processes.length,
      routeRows: source.steps.length,
    },
    desired: {
      products: analysis.products.length,
      productsReview: analysis.products.filter((p) => p.reviewStatus === "REVIEW").length,
      processes: analysis.processes.length,
      processesReview: analysis.processes.filter((p) => p.reviewStatus === "REVIEW").length,
      routes: analysis.products.filter((p) => p.steps.length).length,
      steps: analysis.products.reduce((a, p) => a + p.steps.length, 0),
    },
    plan: { ...plan.counts, unchanged: plan.unchanged },
    conflicts: plan.conflicts,
    errors,
    warnings,
    dataReview,
  });

  if (!opts.apply || refusal) {
    // DRY-RUN (or refused APPLY): read-only.
    return report(await planImport(db, analysis), false, null);
  }

  return db.$transaction(
    async (tx) => {
      // One importer at a time; the plan is recomputed inside the transaction.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('catalog_import'))`;
      const plan = await planImport(tx, analysis);
      const importId = crypto.randomUUID();
      const audit = (action: string, entityType: string, entityId: string, after: unknown) =>
        tx.auditLog.create({
          data: {
            actorId: null,
            action,
            entityType,
            entityId,
            after: JSON.parse(JSON.stringify(after)),
            metadata: {
              importId,
              runBy: opts.runBy,
              sourceFile: opts.sourceFile,
              sha256: opts.sha256,
            },
            createdAt: startedAt,
          },
        });

      if (!planIsEmpty(plan)) {
        for (const ch of plan.processes) {
          if (ch.kind === "CREATE") {
            const p = await tx.process.create({
              data: {
                code: ch.process.code,
                name: ch.process.name,
                department: ch.process.department,
                dataReviewStatus: ch.process.reviewStatus,
                dataReviewNotes: ch.process.notes,
                sourceMetadata: JSON.parse(JSON.stringify(ch.process.sourceMetadata)),
              },
            });
            await audit("CATALOG_IMPORT_PROCESS", "process", p.id, ch.process);
          } else {
            await tx.process.update({ where: { id: ch.id }, data: ch.fields });
            await audit("CATALOG_IMPORT_PROCESS_FILL", "process", ch.id, ch.fields);
          }
        }
        for (const ch of plan.products) {
          const p = await tx.product.create({
            data: {
              partNumber: ch.product.partNumber,
              description: null, // D8: not in the source
              active: true, // REVIEW is data quality, not an operational block
              dataReviewStatus: ch.product.reviewStatus,
              dataReviewNotes: ch.product.notes,
            }, // D9: no price record — unknown price
          });
          await audit("CATALOG_IMPORT_PRODUCT", "product", p.id, {
            partNumber: p.partNumber,
            reviewStatus: ch.product.reviewStatus,
            notes: ch.product.notes,
          });
        }
        const procIds = new Map(
          (await tx.process.findMany({ select: { id: true, code: true } })).map((p) => [
            p.code,
            p.id,
          ]),
        );
        for (const ch of plan.routes) {
          const product = await tx.product.findUniqueOrThrow({
            where: { partNumber: ch.partNumber },
          });
          await tx.$queryRaw`SELECT id FROM product WHERE id = ${product.id}::uuid FOR UPDATE`;
          const last = await tx.productRouteVersion.findFirst({
            where: { productId: product.id },
            orderBy: { version: "desc" },
          });
          await tx.productRouteVersion.updateMany({
            where: { productId: product.id, isCurrent: true },
            data: { isCurrent: false },
          });
          const version = (last?.version ?? 0) + 1;
          const rv = await tx.productRouteVersion.create({
            data: { productId: product.id, version, isCurrent: true },
          });
          await tx.productRouteStep.createMany({
            data: ch.product.steps.map((s) => ({
              routeVersionId: rv.id,
              sequence: s.order, // step_order: identity and execution order
              processId: procIds.get(s.processCode)!,
              routingSeq: s.routingSeq, // informational, may repeat
              requiresQualitySeal: s.requiresQualitySeal,
              stepClass: s.stepClass,
            })),
          });
          await audit("CATALOG_IMPORT_ROUTE", "product", product.id, {
            partNumber: ch.partNumber,
            version,
            fromVersion: ch.fromVersion,
            steps: ch.product.steps,
          });
        }
      }
      // The database now holds the REAL catalog (B6).
      await tx.systemConfig.upsert({
        where: { key: "dataMode" },
        update: {},
        create: { key: "dataMode", value: "REAL" },
      });
      const r = report(plan, true, importId);
      await tx.catalogImport.create({
        data: {
          id: importId,
          sourceFile: opts.sourceFile,
          sha256: opts.sha256,
          mode: "APPLY",
          result: warnings.length || dataReview.length ? "WARNINGS" : "OK",
          runBy: opts.runBy,
          dataMode: opts.dataMode,
          startedAt,
          finishedAt: new Date(),
          counts: JSON.parse(JSON.stringify({ desired: r.desired, plan: r.plan })),
          warnings: JSON.parse(JSON.stringify(warnings)),
          errors: [],
          report: JSON.parse(JSON.stringify({ dataReview, conflicts: r.conflicts })),
        },
      });
      return r;
    },
    { maxWait: 10_000, timeout: 180_000 },
  );
}
