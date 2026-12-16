import { isShipStep, pendingShipSteps, type Actor, type Ctx } from "@/domain/load/snapshot";
import { readLoadSnapshot } from "@/infrastructure/db/load-repository";
import type { Tx } from "@/infrastructure/db/types";
import { runLoadCommandInTx } from "./load-commands";

/**
 * BR-54: scanning a load's box onto the truck fulfils its 42SH000 SHIP step. A route without
 * SHIP (or already fulfilled) leaves the load untouched.
 */
export async function completeShipStep(
  tx: Tx,
  actor: Actor,
  ctx: Ctx,
  input: { loadCode: string; shipmentNumber: string; dock: number; clientActionId: string },
) {
  const load = await tx.load.findUnique({ where: { code: input.loadCode }, select: { id: true } });
  if (!load || !pendingShipSteps(await readLoadSnapshot(tx, load.id)).length) return;
  await runLoadCommandInTx(tx, actor, ctx, {
    code: input.loadCode,
    expectedVersion: null, // the dock scan is the freshness check
    command: { type: "COMPLETE_SHIP", shipmentNumber: input.shipmentNumber, dock: input.dock },
    clientActionId: input.clientActionId,
  });
}

/** BR-54: the scanned box came off that truck before it shipped → its SHIP step reopens. */
export async function reopenShipStep(
  tx: Tx,
  actor: Actor,
  ctx: Ctx,
  input: { loadCode: string; shipmentNumber: string; reason: string; clientActionId: string },
) {
  const load = await tx.load.findUnique({ where: { code: input.loadCode }, select: { id: true } });
  if (!load) return;
  const snap = await readLoadSnapshot(tx, load.id);
  if (!snap.steps.some((st) => isShipStep(st) && st.status === "COMPLETED")) return;
  await runLoadCommandInTx(tx, actor, ctx, {
    code: input.loadCode,
    expectedVersion: null,
    command: { type: "REOPEN_SHIP", shipmentNumber: input.shipmentNumber, reason: input.reason },
    clientActionId: input.clientActionId,
  });
}
