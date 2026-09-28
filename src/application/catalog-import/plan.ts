import type { PrismaClient } from "@/generated/prisma/client";
import type { Tx } from "@/infrastructure/db/types";
import type { Analysis, DesiredProcess, DesiredProduct } from "./analyze";

/**
 * What an import would change, computed against PostgreSQL. Idempotent by natural keys:
 * - Process by code, Product by part number: never duplicated.
 * - Existing records are NEVER overwritten (they may have been edited in Configuración);
 *   the importer only fills fields that are still unknown (null) and reports conflicts.
 * - Route: identical to the current version (same order, operation and routing_seq) → nothing;
 *   different → a NEW version (loads keep their frozen route).
 */
export type ProcessChange =
  | { kind: "CREATE"; process: DesiredProcess }
  | { kind: "FILL"; code: string; id: string; fields: { name?: string; department?: number } };
export type ProductChange = { kind: "CREATE"; product: DesiredProduct };
export type RouteChange = {
  partNumber: string;
  kind: "NEW_ROUTE" | "NEW_VERSION";
  fromVersion: number | null;
  product: DesiredProduct;
};
export type ImportPlan = {
  processes: ProcessChange[];
  products: ProductChange[];
  routes: RouteChange[];
  unchanged: { processes: number; products: number; routes: number };
  conflicts: string[];
  counts: {
    processesToCreate: number;
    processesToFill: number;
    productsToCreate: number;
    routeVersionsToCreate: number;
    routeStepsToCreate: number;
  };
};

const routeKey = (steps: { processCode: string; routingSeq: number | null }[]) =>
  steps.map((s) => `${s.processCode}@${s.routingSeq ?? "-"}`).join(" > ");

export async function planImport(db: PrismaClient | Tx, analysis: Analysis): Promise<ImportPlan> {
  const conflicts: string[] = [];
  const existingProcesses = new Map(
    (
      await db.process.findMany({ where: { code: { in: analysis.processes.map((p) => p.code) } } })
    ).map((p) => [p.code, p]),
  );
  const processes: ProcessChange[] = [];
  let processesUnchanged = 0;
  for (const p of analysis.processes) {
    const cur = existingProcesses.get(p.code);
    if (!cur) {
      processes.push({ kind: "CREATE", process: p });
      continue;
    }
    const fields: { name?: string; department?: number } = {};
    if (cur.name === null && p.name) fields.name = p.name;
    else if (p.name && cur.name !== p.name)
      conflicts.push(
        `Proceso ${p.code}: ATLAS "${cur.name}" vs fuente "${p.name}" (se conserva ATLAS).`,
      );
    if (cur.department === null && p.department !== null) fields.department = p.department;
    else if (p.department !== null && cur.department !== p.department)
      conflicts.push(
        `Proceso ${p.code}: depto ATLAS ${cur.department} vs fuente ${p.department} (se conserva ATLAS).`,
      );
    if (Object.keys(fields).length)
      processes.push({ kind: "FILL", code: p.code, id: cur.id, fields });
    else processesUnchanged += 1;
  }

  const existingProducts = new Map(
    (
      await db.product.findMany({
        where: { partNumber: { in: analysis.products.map((p) => p.partNumber) } },
        include: {
          routeVersions: {
            where: { isCurrent: true },
            include: { steps: { orderBy: { sequence: "asc" }, include: { process: true } } },
          },
        },
      })
    ).map((p) => [p.partNumber, p]),
  );
  const products: ProductChange[] = [];
  const routes: RouteChange[] = [];
  let productsUnchanged = 0;
  let routesUnchanged = 0;
  for (const p of analysis.products) {
    const cur = existingProducts.get(p.partNumber);
    if (!cur) products.push({ kind: "CREATE", product: p });
    else productsUnchanged += 1;
    if (!p.steps.length) continue;
    const current = cur?.routeVersions[0];
    if (!current) {
      routes.push({ partNumber: p.partNumber, kind: "NEW_ROUTE", fromVersion: null, product: p });
      continue;
    }
    const now = routeKey(
      current.steps.map((s) => ({ processCode: s.process.code, routingSeq: s.routingSeq })),
    );
    if (now === routeKey(p.steps)) routesUnchanged += 1;
    else
      routes.push({
        partNumber: p.partNumber,
        kind: "NEW_VERSION",
        fromVersion: current.version,
        product: p,
      });
  }

  return {
    processes,
    products,
    routes,
    unchanged: {
      processes: processesUnchanged,
      products: productsUnchanged,
      routes: routesUnchanged,
    },
    conflicts,
    counts: {
      processesToCreate: processes.filter((p) => p.kind === "CREATE").length,
      processesToFill: processes.filter((p) => p.kind === "FILL").length,
      productsToCreate: products.length,
      routeVersionsToCreate: routes.length,
      routeStepsToCreate: routes.reduce((a, r) => a + r.product.steps.length, 0),
    },
  };
}

export function planIsEmpty(plan: ImportPlan): boolean {
  return !plan.processes.length && !plan.products.length && !plan.routes.length;
}
