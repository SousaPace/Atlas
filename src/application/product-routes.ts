import { z } from "zod";
import { DomainError } from "@/domain/errors";
import { MAX_ROUTE_STEPS } from "@/domain/load/create";
import type { Actor } from "@/domain/load/snapshot";
import { assertCan } from "@/domain/permissions";
import { withIdempotency } from "@/infrastructure/db/idempotency";
import { TX_OPTIONS, type Deps } from "./deps";

const stepSchema = z.object({
  processCode: z.string().trim().min(1),
  /** Source routing sequence; informational, may repeat. */
  routingSeq: z.number().int().min(0).max(1_000_000).nullish(),
  /** Omitted → BR-05: the step with routing_seq 900 requires Quality. */
  requiresQualitySeal: z.boolean().nullish(),
  stepClass: z.enum(["OPERATIONAL", "SYSTEM", "REVIEW_REQUIRED"]).nullish(),
});
export type RouteStepInput = z.infer<typeof stepSchema>;

/** Steps in execution ORDER (array order = step_order). `processCodes` is the short form. */
export const publishRouteSchema = z
  .object({
    clientActionId: z.uuid(),
    partNumber: z.string().trim().min(1),
    steps: z.array(stepSchema).min(1).max(MAX_ROUTE_STEPS).optional(),
    processCodes: z.array(z.string().trim().min(1)).min(1).max(MAX_ROUTE_STEPS).optional(),
  })
  .refine((r) => r.steps || r.processCodes, { message: "La ruta necesita al menos un paso." });

/** BR-05 (revised): Quality is required at the step whose routing_seq is 900, unless set. */
export const QUALITY_ROUTING_SEQ = 900;
export function normalizeSteps(steps: RouteStepInput[]) {
  return steps.map((st) => ({
    processCode: st.processCode.toUpperCase(),
    routingSeq: st.routingSeq ?? null,
    requiresQualitySeal: st.requiresQualitySeal ?? st.routingSeq === QUALITY_ROUTING_SEQ,
    stepClass: st.stepClass ?? ("OPERATIONAL" as const),
  }));
}

/**
 * Publishes a NEW immutable route version for a product and makes it current.
 * Existing loads keep their frozen copy; only loads created afterwards use the new route.
 */
export async function publishProductRoute(deps: Deps, actor: Actor, raw: unknown) {
  assertCan(actor.role, "config.manage");
  const parsed = publishRouteSchema.safeParse(raw);
  if (!parsed.success)
    throw new DomainError("INVALID_INPUT", "Ruta inválida.", { issues: parsed.error.issues });
  const req = parsed.data;
  const steps = normalizeSteps(
    req.steps ?? req.processCodes!.map((processCode) => ({ processCode })),
  );
  const codes = [...new Set(steps.map((st) => st.processCode))];

  const { result } = await deps.db.$transaction(
    (tx) =>
      withIdempotency(
        tx,
        {
          clientActionId: req.clientActionId,
          userId: actor.userId,
          actionType: "PUBLISH_ROUTE",
          request: req,
        },
        async () => {
          const product = await tx.product.findUnique({ where: { partNumber: req.partNumber } });
          if (!product)
            throw new DomainError("NOT_FOUND", `No existe el número de parte ${req.partNumber}.`);
          // Serialize route publications for this product.
          await tx.$queryRaw`SELECT id FROM product WHERE id = ${product.id}::uuid FOR UPDATE`;

          const processes = await tx.process.findMany({
            where: { code: { in: codes } },
          });
          const byCode = new Map(processes.map((p) => [p.code, p]));
          const missing = codes.filter((c) => !byCode.get(c)?.active);
          if (missing.length) {
            throw new DomainError(
              "INVALID_INPUT",
              `Procesos inexistentes o inactivos: ${missing.join(", ")}.`,
            );
          }

          const previous = await tx.productRouteVersion.findFirst({
            where: { productId: product.id },
            orderBy: { version: "desc" },
            include: { steps: { orderBy: { sequence: "asc" }, include: { process: true } } },
          });
          const version = (previous?.version ?? 0) + 1;

          await tx.productRouteVersion.updateMany({
            where: { productId: product.id, isCurrent: true },
            data: { isCurrent: false },
          });
          const created = await tx.productRouteVersion.create({
            data: {
              productId: product.id,
              version,
              isCurrent: true,
              createdById: actor.userId,
              steps: {
                // sequence = step ORDER (identity inside the version); routing_seq may repeat.
                create: steps.map((st, i) => ({
                  sequence: i + 1,
                  processId: byCode.get(st.processCode)!.id,
                  routingSeq: st.routingSeq,
                  requiresQualitySeal: st.requiresQualitySeal,
                  stepClass: st.stepClass,
                })),
              },
            },
          });
          await tx.auditLog.create({
            data: {
              actorId: actor.userId,
              action: "PUBLISH_ROUTE",
              entityType: "product",
              entityId: product.id,
              before: previous
                ? {
                    version: previous.version,
                    steps: previous.steps.map((s) => ({
                      processCode: s.process.code,
                      routingSeq: s.routingSeq,
                      requiresQualitySeal: s.requiresQualitySeal,
                      stepClass: s.stepClass,
                    })),
                  }
                : undefined,
              after: { version, steps },
              metadata: { partNumber: product.partNumber, ...deps.auditMetadata },
              clientActionId: req.clientActionId,
            },
          });
          return { routeVersionId: created.id, version };
        },
      ),
    TX_OPTIONS,
  );
  return result;
}
