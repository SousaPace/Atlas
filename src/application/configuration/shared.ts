import { z } from "zod";
import { DomainError } from "@/domain/errors";
import type { Actor, Ctx } from "@/domain/load/snapshot";
import { assertCan } from "@/domain/permissions";
import { withIdempotency } from "@/infrastructure/db/idempotency";
import type { Tx } from "@/infrastructure/db/types";
import { TX_OPTIONS, makeCtx, type Deps } from "../deps";

/** Fields every configuration command carries. */
export const base = { clientActionId: z.uuid() };
export const text = (max: number) => z.string().trim().max(max);
/** Activation/deactivation and corrections always need a reason (BR-38, BR-36). */
export const reasonText = z.string().trim().min(3, "Escribe el motivo.").max(500);

type Audit = {
  action: string;
  entityType: string;
  entityId: string;
  before?: unknown;
  after?: unknown;
  metadata?: object;
};

/**
 * Runs one configuration change: permission (config.manage) → validation → idempotency →
 * transaction → audit (who, when, before/after). Every configuration change goes through here.
 */
export async function configAction<S extends z.ZodType<{ clientActionId: string }>, R>(
  deps: Deps,
  actor: Actor,
  raw: unknown,
  schema: S,
  actionType: string,
  fn: (tx: Tx, req: z.infer<S>, ctx: Ctx, audit: (a: Audit) => Promise<void>) => Promise<R>,
): Promise<R> {
  assertCan(actor.role, "config.manage");
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    throw new DomainError("INVALID_INPUT", parsed.error.issues[0]?.message ?? "Datos inválidos.", {
      issues: parsed.error.issues,
    });
  }
  const req = parsed.data;
  const ctx = makeCtx(deps);
  const { result } = await deps.db.$transaction(
    (tx) =>
      withIdempotency(
        tx,
        { clientActionId: req.clientActionId, userId: actor.userId, actionType, request: req },
        () =>
          fn(tx, req, ctx, async (a) => {
            await tx.auditLog.create({
              data: {
                actorId: actor.userId,
                action: a.action,
                entityType: a.entityType,
                entityId: a.entityId,
                before: a.before === undefined ? undefined : json(a.before),
                after: a.after === undefined ? undefined : json(a.after),
                metadata: json({ role: actor.role, ...(a.metadata ?? {}), ...deps.auditMetadata }),
                clientActionId: req.clientActionId,
                createdAt: ctx.now,
              },
            });
          }),
      ),
    TX_OPTIONS,
  );
  return result as R;
}

const json = (v: unknown) => JSON.parse(JSON.stringify(v));

/** "YYYY-MM-DD" plant date → Date at UTC midnight (how @db.Date columns are stored). */
export const dateOnly = (s: string) => new Date(`${s}T00:00:00.000Z`);
export const planDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Fecha inválida.");
