import { z } from "zod";
import { DomainError } from "@/domain/errors";
import { parseScannedCode } from "@/domain/ids";
import type { Actor } from "@/domain/load/snapshot";
import { DEFAULT_SHIFT_SCHEDULE, plantDateOf } from "@/domain/shifts";
import { validateBox } from "@/domain/warehouse/validate";
import { withIdempotency } from "@/infrastructure/db/idempotency";
import type { Tx } from "@/infrastructure/db/types";
import { TX_OPTIONS, makeCtx, type Deps } from "./deps";
import { runLoadCommandInTx } from "./load-commands";
import { boxData, dataColumns, lockPosition, occupiedAt } from "./warehouse";

/**
 * BR-47 (2026-12-15): ONE inventory. An FG load enters the warehouse by being placed in its box
 * (rack · side · position); the box is linked to the load and holds all its pieces. One load =
 * one printed ticket = ONE box (2026-12-16, owner's decision). That is the only way in, so the
 * warehouse (what Argos shows) and the loads never diverge. When the load leaves completely
 * (shipped), its box is removed with it.
 */

const placementSchema = z.object({
  rack: z.string().trim().min(1).max(40),
  side: z.string().trim().min(1).max(40),
  position: z.string().trim().max(4).default(""),
});
export type Placement = z.infer<typeof placementSchema>;

export const enterWarehouseSchema = z.object({
  clientActionId: z.uuid(),
  loadCode: z.string().trim().min(1).max(60),
  expectedVersion: z.number().int().min(1),
  place: placementSchema,
});

export async function enterWarehouseUseCase(deps: Deps, actor: Actor, raw: unknown) {
  const parsed = enterWarehouseSchema.safeParse(raw);
  if (!parsed.success) {
    throw new DomainError(
      "INVALID_INPUT",
      "Captura dónde queda la caja de la carga: rack o área y posición.",
      { issues: parsed.error.issues },
    );
  }
  const req = parsed.data;
  const code = parseScannedCode(req.loadCode);
  if (!code) throw new DomainError("INVALID_INPUT", `"${req.loadCode}" no es un código de carga.`);
  const ctx = makeCtx(deps);
  const today = plantDateOf(ctx.now, DEFAULT_SHIFT_SCHEDULE.timeZone);

  const { result, replayed } = await deps.db.$transaction(
    (tx) =>
      withIdempotency(
        tx,
        {
          clientActionId: req.clientActionId,
          userId: actor.userId,
          actionType: "ENTER_WAREHOUSE",
          request: { ...req, code },
        },
        async () => {
          // Lock + state + permission (warehouse.enter) through the domain command.
          const { before, decision } = await runLoadCommandInTx(tx, actor, ctx, {
            code,
            expectedVersion: req.expectedVersion,
            command: { type: "ENTER_WAREHOUSE" },
            clientActionId: req.clientActionId,
          });
          const boxId = await placeBox(tx, actor, ctx.now, today, before, req.place);
          return { loadCode: code, version: decision.state.version, boxIds: [boxId] };
        },
      ),
    TX_OPTIONS,
  );
  return { ...result, replayed };
}

async function placeBox(
  tx: Tx,
  actor: Actor,
  now: Date,
  today: string,
  load: { id: string; code: string; partNumber: string; quantity: number },
  p: Placement,
): Promise<string> {
  const input = {
    kind: "FG",
    partNumber: load.partNumber,
    wipStep: "",
    rack: p.rack,
    side: p.side,
    position: p.position,
    pieces: String(load.quantity),
    addedOn: today,
    shopOrder: "",
    shopOrderDate: "",
    copies: 1,
  };
  const pre = validateBox(input, { routeSteps: undefined, today, occupied: 0 });
  if ("errors" in pre) throw new DomainError("INVALID_INPUT", pre.errors.join(" "));
  if (pre.value.position === null && !/^AD\d/.test(pre.value.rack)) {
    throw new DomainError("INVALID_INPUT", `Escribe la posición (1–30) en ${pre.value.side}.`);
  }
  await lockPosition(tx, pre.value);
  const checked = validateBox(input, {
    routeSteps: undefined,
    today,
    occupied: await occupiedAt(tx, pre.value),
  });
  if ("errors" in checked) throw new DomainError("INVALID_INPUT", checked.errors.join(" "));
  const box = await tx.warehouseBox.create({
    data: {
      ...dataColumns(checked.value),
      loadId: load.id,
      createdAt: now,
      createdById: actor.userId,
    },
  });
  await tx.warehouseBoxMovement.create({
    data: {
      boxId: box.id,
      type: "CREATE",
      occurredAt: now,
      actorId: actor.userId,
      actorRole: actor.role,
      after: JSON.parse(JSON.stringify(boxData(box))),
      reason: `Entrada a almacén de ${load.code}`,
    },
  });
  return box.id;
}

/**
 * BR-47: a load that left completely (shipped, 0 pieces) takes its boxes with it: they are
 * removed (logical, with reason and history), so the warehouse never shows pieces that left.
 */
export async function removeBoxesOfEmptiedLoad(
  tx: Tx,
  actor: Actor,
  now: Date,
  loadId: string,
  reason: string,
) {
  const load = await tx.load.findUniqueOrThrow({
    where: { id: loadId },
    select: { quantity: true },
  });
  if (load.quantity > 0) return 0;
  const boxes = await tx.warehouseBox.findMany({ where: { loadId, removedAt: null } });
  for (const b of boxes) {
    await tx.warehouseBox.update({
      where: { id: b.id },
      data: {
        version: { increment: 1 },
        removedAt: now,
        removedReason: reason,
        removedById: actor.userId,
      },
    });
    await tx.warehouseBoxMovement.create({
      data: {
        boxId: b.id,
        type: "REMOVE",
        occurredAt: now,
        actorId: actor.userId,
        actorRole: actor.role,
        before: JSON.parse(JSON.stringify(boxData(b))),
        reason,
      },
    });
  }
  return boxes.length;
}
