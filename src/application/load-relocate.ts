import { z } from "zod";
import { DomainError } from "@/domain/errors";
import { parseScannedCode } from "@/domain/ids";
import type { Actor } from "@/domain/load/snapshot";
import { assertCan } from "@/domain/permissions";
import { withIdempotency } from "@/infrastructure/db/idempotency";
import { TX_OPTIONS, makeCtx, type Deps } from "./deps";
import { relocationPlan } from "@/domain/load/commands";
import { readLoadSnapshot } from "@/infrastructure/db/load-repository";
import { runLoadCommandInTx } from "./load-commands";
import { assertActorPassword } from "./load-trash";

/**
 * BR-55 (2026-12-16): ADMIN/SUPERADMIN place a load at the step where it really is — the current
 * one or a later one of its route, or the end of the route (it then waits for its warehouse
 * entry). Every production step it skipped is filled (CC seal by the admin, at the load's
 * quantity) and an open "not here" report is resolved. Requires the admin's password.
 */
export const relocateSchema = z.object({
  clientActionId: z.uuid(),
  loadCode: z.string().min(1).max(40),
  expectedVersion: z.number().int().min(1),
  /** Route step position; null = end of the route (warehouse entry). */
  targetPosition: z.number().int().min(1).nullable(),
  note: z.string().trim().min(1, "Escribe el motivo.").max(500),
  password: z.string().min(1, "Escribe tu contraseña.").max(200),
});

export async function relocateLoadUseCase(deps: Deps, actor: Actor, raw: unknown) {
  assertCan(actor.role, "load.relocate");
  const parsed = relocateSchema.safeParse(raw);
  if (!parsed.success) {
    throw new DomainError("INVALID_INPUT", parsed.error.issues[0]?.message ?? "Datos inválidos.", {
      issues: parsed.error.issues,
    });
  }
  const req = parsed.data;
  const code = parseScannedCode(req.loadCode);
  if (!code) throw new DomainError("INVALID_INPUT", `"${req.loadCode}" no es un código de carga.`);
  await assertActorPassword(deps, actor, req.password, `relocate ${code}`);
  const ctx = makeCtx(deps);
  const { result, replayed } = await deps.db.$transaction(
    (tx) =>
      withIdempotency(
        tx,
        {
          clientActionId: req.clientActionId,
          userId: actor.userId,
          actionType: "RELOCATE",
          request: { code, targetPosition: req.targetPosition, note: req.note },
        },
        async () => {
          // Plan on the current state; the first command checks the version the admin saw.
          const found = await tx.load.findUnique({ where: { code }, select: { id: true } });
          if (!found) throw new DomainError("NOT_FOUND", `No existe la carga ${code}.`);
          const snap = await readLoadSnapshot(tx, found.id);
          if (snap.inventoryState !== "PRODUCTION") {
            throw new DomainError("INVALID_STATE", `La carga ${code} ya no está en producción.`);
          }
          const { fill } = relocationPlan(snap, req.targetPosition);
          let expectedVersion: number | null = req.expectedVersion;
          const events: string[] = [];
          // One command per skipped step: every admin seal has its own event (BR-55).
          for (const st of fill) {
            const r = await runLoadCommandInTx(tx, actor, ctx, {
              code,
              expectedVersion,
              command: { type: "FILL_STEP", stepId: st.id },
              clientActionId: req.clientActionId,
            });
            events.push(...r.decision.events.map((e) => e.type));
            expectedVersion = null;
          }
          const { decision } = await runLoadCommandInTx(tx, actor, ctx, {
            code,
            expectedVersion,
            command: {
              type: "RELOCATE",
              targetPosition: req.targetPosition,
              note: req.note,
              filledStepIds: fill.map((st) => st.id),
            },
            clientActionId: req.clientActionId,
          });
          events.push(...decision.events.map((e) => e.type));
          return { code, version: decision.state.version, events };
        },
      ),
    TX_OPTIONS,
  );
  return { ...result, replayed };
}
