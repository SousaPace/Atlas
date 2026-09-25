import { z } from "zod";
import { DomainError } from "@/domain/errors";
import { createLoad } from "@/domain/load/create";
import type { Actor } from "@/domain/load/snapshot";
import { withIdempotency } from "@/infrastructure/db/idempotency";
import { insertNewLoad } from "@/infrastructure/db/load-repository";
import { TX_OPTIONS, makeCtx, type Deps } from "./deps";

export const createLoadRequestSchema = z.object({
  clientActionId: z.uuid(),
  partNumber: z.string().trim().min(1).max(60),
  shopOrderNumber: z.string().trim().min(1).max(60),
  quantity: z.number().int().min(1).max(1_000_000),
});

export type CreateLoadResult = { loadId: string; code: string; version: number; replayed: boolean };

export async function createLoadUseCase(
  deps: Deps,
  actor: Actor,
  raw: unknown,
): Promise<CreateLoadResult> {
  const parsed = createLoadRequestSchema.safeParse(raw);
  if (!parsed.success) {
    throw new DomainError("INVALID_INPUT", "Datos incompletos o inválidos. Revisa la captura.", {
      issues: parsed.error.issues,
    });
  }
  const req = parsed.data;
  const ctx = makeCtx(deps);

  const { result, replayed } = await deps.db.$transaction(
    (tx) =>
      withIdempotency(
        tx,
        {
          clientActionId: req.clientActionId,
          userId: actor.userId,
          actionType: "CREATE_LOAD",
          request: req,
        },
        async () => {
          const product = await tx.product.findUnique({
            where: { partNumber: req.partNumber },
            include: {
              routeVersions: {
                where: { isCurrent: true },
                include: { steps: { include: { process: true }, orderBy: { sequence: "asc" } } },
              },
            },
          });
          if (!product)
            throw new DomainError("NOT_FOUND", `No existe el número de parte ${req.partNumber}.`);
          const route = product.routeVersions[0];
          if (!route) {
            throw new DomainError(
              "INVALID_STATE",
              `El número de parte ${req.partNumber} no tiene ruta vigente.`,
            );
          }

          // BR-10 (pending): shop orders are captured manually and created on first use.
          // An existing order for a different PN is rejected instead of silently mixing.
          let shopOrder = await tx.shopOrder.findUnique({ where: { number: req.shopOrderNumber } });
          if (shopOrder && shopOrder.productId !== product.id) {
            throw new DomainError(
              "INVALID_STATE",
              `El Shop Order ${req.shopOrderNumber} está registrado para otro número de parte. Verifica con tu supervisor.`,
            );
          }
          shopOrder ??= await tx.shopOrder.create({
            data: { number: req.shopOrderNumber, productId: product.id, source: "MANUAL" },
          });

          const [{ seq }] = await tx.$queryRaw<
            { seq: bigint }[]
          >`SELECT nextval('load_code_seq') AS seq`;

          const created = createLoad(
            {
              sequence: Number(seq),
              product: { id: product.id, partNumber: product.partNumber, active: product.active },
              shopOrderNumber: shopOrder.number,
              quantity: req.quantity,
              route: {
                versionId: route.id,
                steps: route.steps.map((s) => ({
                  sequence: s.sequence,
                  processId: s.processId,
                  processCode: s.process.code,
                  processName: s.process.name,
                  requiresQualitySeal: s.process.requiresQualitySeal,
                  targetMinutes: s.process.targetMinutes,
                  processActive: s.process.active,
                })),
              },
            },
            actor,
            ctx,
          );

          await insertNewLoad(tx, {
            ...created,
            productId: product.id,
            shopOrderId: shopOrder.id,
            routeVersionId: route.id,
            actor,
            clientActionId: req.clientActionId,
            now: ctx.now,
          });
          return {
            loadId: created.state.id,
            code: created.state.code,
            version: created.state.version,
          };
        },
      ),
    TX_OPTIONS,
  );
  return { ...result, replayed };
}
