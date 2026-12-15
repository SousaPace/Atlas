import { z } from "zod";
import { DomainError } from "@/domain/errors";
import { parseScannedCode } from "@/domain/ids";
import { convertToVariants, isVariantOf, type ConversionOutput } from "@/domain/load/multi";
import type { RouteTemplateStep } from "@/domain/load/create";
import type { Actor } from "@/domain/load/snapshot";
import { assertCan } from "@/domain/permissions";
import type { PrismaClient } from "@/generated/prisma/client";
import { withIdempotency } from "@/infrastructure/db/idempotency";
import {
  insertLineage,
  insertNewLoad,
  lockLoads,
  persistDecision,
  readLoadSnapshot,
} from "@/infrastructure/db/load-repository";
import type { Tx } from "@/infrastructure/db/types";
import { TX_OPTIONS, makeCtx, type Deps } from "./deps";

/**
 * BR-46: conversion of a base part into its -M# variants at the machining step
 * (domain rule in convertToVariants). Machining = processes of the CNC department (101) of the
 * ERP operation catalog (42MC…, 42CN…).
 */
export const MACHINING_DEPARTMENT = 101;

type Db = PrismaClient | Tx;

/** Ids of the machining processes (CNC department). */
export async function machiningProcessIds(db: Db): Promise<Set<string>> {
  const rows = await db.process.findMany({
    where: { department: MACHINING_DEPARTMENT },
    select: { id: true },
  });
  return new Set(rows.map((r) => r.id));
}

/** The -M# variants of a part number that have a current route, M1 before M2 before M10. */
export async function variantsOf(db: Db, basePartNumber: string) {
  const rows = await db.product.findMany({
    where: {
      partNumber: { startsWith: `${basePartNumber}-M`, mode: "insensitive" },
      routeVersions: { some: { isCurrent: true } },
    },
    include: {
      routeVersions: {
        where: { isCurrent: true },
        include: { steps: { include: { process: true }, orderBy: { sequence: "asc" } } },
      },
    },
  });
  const n = (pn: string) => Number(/-M(\d+)$/i.exec(pn)?.[1] ?? 0);
  return rows
    .filter((p) => isVariantOf(p.partNumber, basePartNumber))
    .sort((a, b) => n(a.partNumber) - n(b.partNumber));
}

function templateSteps(
  steps: {
    sequence: number;
    processId: string;
    requiresQualitySeal: boolean;
    routingSeq: number | null;
    stepClass: RouteTemplateStep["stepClass"];
    process: { code: string; name: string | null; targetMinutes: number | null; active: boolean };
  }[],
): RouteTemplateStep[] {
  return steps.map((s) => ({
    sequence: s.sequence,
    processId: s.processId,
    processCode: s.process.code,
    processName: s.process.name ?? "",
    requiresQualitySeal: s.requiresQualitySeal,
    targetMinutes: s.process.targetMinutes,
    processActive: s.process.active,
    routingSeq: s.routingSeq,
    stepClass: s.stepClass,
  }));
}

/** For the load screen: variant, and where it goes after its machining step. */
export type ConversionOption = { partNumber: string; next: string };

export async function conversionOptions(db: Db, basePartNumber: string) {
  const machining = await machiningProcessIds(db);
  return (await variantsOf(db, basePartNumber)).map((p): ConversionOption => {
    const steps = p.routeVersions[0].steps;
    const k = steps.findIndex((s) => machining.has(s.processId));
    const label = (s: (typeof steps)[number]) =>
      s.process.name ? `${s.process.code} ${s.process.name}` : s.process.code;
    return {
      partNumber: p.partNumber,
      next:
        k < 0
          ? "sin paso de maquinado en su ruta"
          : `${label(steps[k])}${k + 1 < steps.length ? ` → ${label(steps[k + 1])}` : ""}`,
    };
  });
}

export const convertRequestSchema = z.object({
  clientActionId: z.uuid(),
  loadCode: z.string().trim().min(1).max(60),
  expectedVersion: z.number().int().min(1),
  outputs: z
    .array(
      z.object({
        partNumber: z.string().trim().min(1).max(60),
        quantity: z.number().int().min(1).max(1_000_000),
      }),
    )
    .min(1)
    .max(30),
});

export type ConvertResult = {
  loadCode: string;
  version: number;
  remaining: number;
  children: { code: string; partNumber: string; quantity: number }[];
  replayed: boolean;
};

export async function convertToVariantsUseCase(
  deps: Deps,
  actor: Actor,
  raw: unknown,
): Promise<ConvertResult> {
  assertCan(actor.role, "load.convert");
  const parsed = convertRequestSchema.safeParse(raw);
  if (!parsed.success) {
    throw new DomainError("INVALID_INPUT", "Captura la cantidad de cada variante.", {
      issues: parsed.error.issues,
    });
  }
  const req = parsed.data;
  const code = parseScannedCode(req.loadCode);
  if (!code) throw new DomainError("INVALID_INPUT", `"${req.loadCode}" no es un código de carga.`);
  const ctx = makeCtx(deps);

  const { result, replayed } = await deps.db.$transaction(
    (tx) =>
      withIdempotency(
        tx,
        {
          clientActionId: req.clientActionId,
          userId: actor.userId,
          actionType: "CONVERT_TO_VARIANTS",
          request: { ...req, code },
        },
        async () => {
          const locked = await lockLoads(tx, [{ code, expectedVersion: req.expectedVersion }]);
          const base = await readLoadSnapshot(tx, locked.get(code)!.id);
          const machining = await machiningProcessIds(tx);
          const variants = await variantsOf(tx, base.partNumber);

          const outputs: ConversionOutput[] = [];
          for (const o of req.outputs) {
            const p = variants.find(
              (v) => v.partNumber.toUpperCase() === o.partNumber.toUpperCase(),
            );
            if (!p) {
              throw new DomainError(
                "INVALID_INPUT",
                `${o.partNumber} no es una variante de ${base.partNumber} con ruta vigente.`,
              );
            }
            const [{ seq }] = await tx.$queryRaw<
              { seq: bigint }[]
            >`SELECT nextval('load_code_seq') AS seq`;
            const route = p.routeVersions[0];
            outputs.push({
              sequence: Number(seq),
              product: { id: p.id, partNumber: p.partNumber, active: p.active },
              quantity: o.quantity,
              route: { versionId: route.id, steps: templateSteps(route.steps) },
            });
          }

          const r = convertToVariants(base, outputs, (id) => machining.has(id), actor, ctx);
          await persistDecision(tx, {
            before: base,
            after: r.base.state,
            events: r.base.events,
            actor,
            action: "CONVERT_TO_VARIANTS",
            clientActionId: req.clientActionId,
            now: ctx.now,
          });
          const shopOrder = await tx.load.findUniqueOrThrow({
            where: { id: base.id },
            select: { shopOrderId: true },
          });
          for (const c of r.children) {
            const eventIds = await insertNewLoad(tx, {
              state: c.state,
              frozenSteps: c.frozenSteps,
              events: c.events,
              productId: c.productId,
              shopOrderId: shopOrder.shopOrderId,
              routeVersionId: c.routeVersionId,
              actor,
              clientActionId: req.clientActionId,
              now: ctx.now,
              action: "CREATE_CONVERSION_CHILD",
              metadata: { parentCode: base.code, quantity: c.state.quantity },
            });
            await insertLineage(tx, c.lineage, eventIds[0], ctx.now);
          }
          return {
            loadCode: code,
            version: r.base.state.version,
            remaining: r.base.state.quantity,
            children: r.children.map((c) => ({
              code: c.state.code,
              partNumber: c.state.partNumber,
              quantity: c.state.quantity,
            })),
          };
        },
      ),
    TX_OPTIONS,
  );
  return { ...result, replayed };
}
