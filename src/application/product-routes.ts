import { z } from "zod";
import { DomainError } from "@/domain/errors";
import { MAX_ROUTE_STEPS } from "@/domain/load/create";
import type { Actor } from "@/domain/load/snapshot";
import { assertCan } from "@/domain/permissions";
import { withIdempotency } from "@/infrastructure/db/idempotency";
import { TX_OPTIONS, type Deps } from "./deps";

export const publishRouteSchema = z.object({
  clientActionId: z.uuid(),
  partNumber: z.string().trim().min(1),
  processCodes: z.array(z.string().trim().min(1)).min(1).max(MAX_ROUTE_STEPS),
});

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
            where: { code: { in: req.processCodes } },
          });
          const byCode = new Map(processes.map((p) => [p.code, p]));
          const missing = req.processCodes.filter((c) => !byCode.get(c)?.active);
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
                create: req.processCodes.map((code, i) => ({
                  sequence: (i + 1) * 10,
                  processId: byCode.get(code)!.id,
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
                    processCodes: previous.steps.map((s) => s.process.code),
                  }
                : undefined,
              after: { version, processCodes: req.processCodes },
              metadata: { partNumber: product.partNumber },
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
