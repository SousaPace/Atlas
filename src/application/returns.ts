import { z } from "zod";
import { DomainError } from "@/domain/errors";
import { nextDerivedCode, returnPrefix } from "@/domain/ids";
import { receiveReturn } from "@/domain/load/multi";
import type { Actor } from "@/domain/load/snapshot";
import { assertCan } from "@/domain/permissions";
import { withIdempotency } from "@/infrastructure/db/idempotency";
import {
  codesWithPrefix,
  insertDerivedLoad,
  insertLineage,
  lockLoads,
  persistDecision,
  readLoadSnapshot,
} from "@/infrastructure/db/load-repository";
import { TX_OPTIONS, makeCtx, type Deps } from "./deps";

export const registerReturnSchema = z.object({
  clientActionId: z.uuid(),
  shipmentItemId: z.uuid(),
  quantity: z.number().int().min(1).max(1_000_000),
  reason: z.enum(["RMA", "PHYSICAL_EXCHANGE", "OTHER"]),
  notes: z.string().trim().max(1000).nullish(),
});

/**
 * BR-14: Quality receives returned pieces as a NEW load (RETURN-LOAD-…-Rn) linked to the
 * original load and the shipment item. The original load is never reactivated.
 */
export async function registerReturnUseCase(deps: Deps, actor: Actor, raw: unknown) {
  assertCan(actor.role, "return.register");
  const parsed = registerReturnSchema.safeParse(raw);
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
          actionType: "REGISTER_RETURN",
          request: req,
        },
        async () => {
          // Serialize returns of the same shipment item (the DB trigger re-checks totals).
          const rows = await tx.$queryRaw<{ id: string }[]>`
          SELECT id FROM shipment_item WHERE id = ${req.shipmentItemId}::uuid FOR UPDATE`;
          if (!rows[0]) throw new DomainError("NOT_FOUND", "No existe esa partida de embarque.");
          const item = await tx.shipmentItem.findUniqueOrThrow({
            where: { id: req.shipmentItemId },
            include: {
              shipment: true,
              load: { select: { id: true, code: true, shopOrderId: true, routeVersionId: true } },
              returns: { select: { quantity: true } },
            },
          });
          const locked = await lockLoads(tx, [{ code: item.load.code, expectedVersion: null }]);
          const original = await readLoadSnapshot(tx, locked.get(item.load.code)!.id);
          const prefix = returnPrefix(original.code);
          const code = nextDerivedCode(prefix, await codesWithPrefix(tx, prefix));
          const returnId = ctx.newId();

          const r = receiveReturn(
            original,
            {
              returnId,
              code,
              quantity: req.quantity,
              alreadyReturned: item.returns.reduce((a, x) => a + x.quantity, 0),
              shippedQuantity: item.quantity,
              reason: req.reason,
              notes: req.notes ?? null,
              shipment: {
                id: item.shipment.id,
                number: item.shipment.number,
                itemId: item.id,
                shipped: item.shipment.status === "SHIPPED",
              },
            },
            actor,
            ctx,
          );

          await persistDecision(tx, {
            before: original,
            after: r.original.state,
            events: r.original.events,
            actor,
            action: "RETURN_RECEIVED",
            clientActionId: req.clientActionId,
            now: ctx.now,
          });
          const createdEvents = await insertDerivedLoad(tx, {
            initial: r.created.initialState,
            final: r.created.state,
            events: r.created.events,
            shopOrderId: item.load.shopOrderId,
            routeVersionId: item.load.routeVersionId,
            actor,
            action: "CREATE_RETURN_LOAD",
            clientActionId: req.clientActionId,
            now: ctx.now,
            metadata: {
              originalCode: original.code,
              shipment: item.shipment.number,
              quantity: req.quantity,
              reason: req.reason,
            },
          });
          await tx.customerReturn.create({
            data: {
              id: returnId,
              shipmentItemId: item.id,
              originalLoadId: original.id,
              resultingLoadId: r.created.state.id,
              holdId: r.holdId,
              quantity: req.quantity,
              reason: req.reason,
              notes: req.notes ?? null,
              createdById: actor.userId,
              createdAt: ctx.now,
            },
          });
          await insertLineage(tx, r.lineage, createdEvents[0], ctx.now);
          return {
            returnId,
            returnLoadCode: code,
            originalCode: original.code,
            shipment: item.shipment.number,
          };
        },
      ),
    TX_OPTIONS,
  );
  return { ...result, replayed };
}
