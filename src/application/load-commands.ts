import { z } from "zod";
import { DomainError } from "@/domain/errors";
import { parseScannedCode } from "@/domain/ids";
import { handleLoadCommand, type LoadCommand } from "@/domain/load/commands";
import type { Actor, Ctx } from "@/domain/load/snapshot";
import type { Tx } from "@/infrastructure/db/types";
import { withIdempotency } from "@/infrastructure/db/idempotency";
import {
  lockLoadByCode,
  persistDecision,
  readLoadSnapshot,
} from "@/infrastructure/db/load-repository";
import { TX_OPTIONS, makeCtx, type Deps } from "./deps";
import { withCatalogReason } from "./reasons";

const text = (max: number) => z.string().trim().max(max);
/** BR-39: catalog reason + free comment (the label is filled from the catalog). */
const catalogReason = {
  reason: text(500).default(""),
  reasonId: z.uuid().nullish(),
  comment: text(1000).nullish(),
};

export const loadCommandSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("CONFIRM_CYCLE") }),
  z.object({
    type: z.literal("CHANGE_QUANTITY"),
    newQuantity: z.number().int().min(0).max(1_000_000),
    reason: text(500).nullish(),
    reasonId: z.uuid().nullish(),
    comment: text(1000).nullish(),
  }),
  z.object({ type: z.literal("CANCEL_VALIDATION"), reason: text(500) }),
  z.object({
    type: z.literal("RESOLVE_INCREASE"),
    discrepancyId: z.uuid(),
    approve: z.boolean(),
    note: text(500),
  }),
  z.object({ type: z.literal("SEAL_QUALITY") }),
  z.object({ type: z.literal("MOVE") }),
  // BR-55: location confirmation before counting; "not here" report; admin dismissal.
  z.object({ type: z.literal("CONFIRM_LOCATION") }),
  z.object({
    type: z.literal("REPORT_MISPLACED"),
    reportedPosition: z.number().int().min(1).nullish(),
    reportedPlace: text(200).nullish(),
    note: text(500).nullish(),
  }),
  z.object({ type: z.literal("DISMISS_MISPLACED"), note: text(500) }),
  z.object({ type: z.literal("PLACE_HOLD"), ...catalogReason, reason: text(200).default("") }),
  z.object({ type: z.literal("RELEASE_HOLD"), holdId: z.uuid(), comment: text(1000) }),
  z.object({
    type: z.literal("RECORD_SCRAP"),
    quantity: z.number().int().min(1).max(1_000_000),
    ...catalogReason,
  }),
  z.object({
    type: z.literal("RESOLVE_HOLD_TO_SCRAP"),
    holdId: z.uuid(),
    quantity: z.number().int().min(1).max(1_000_000),
    ...catalogReason,
  }),
  z.object({
    type: z.literal("DISPOSITION_RETURN"),
    resolution: z.enum(["RESTOCK", "SCRAP", "REWORK"]),
    note: text(500),
    returnToPosition: z.number().int().min(1).nullish(),
  }),
  // ENTER_WAREHOUSE is NOT accepted here: a load enters the warehouse only by being placed in
  // boxes (BR-47, enterWarehouseUseCase).
  z.object({
    type: z.literal("RECORD_TICKET_PRINT"),
    copies: z.number().int().min(1).max(10),
    format: text(40),
    reason: text(500).nullish(),
  }),
]) satisfies z.ZodType<LoadCommand>;

export const loadCommandRequestSchema = z.object({
  clientActionId: z.uuid(),
  loadCode: z.string().min(1).max(40),
  /**
   * Version the operator was looking at (REQUIRED). Rejects actions based on a stale screen,
   * e.g. a Cycle Counter confirming after a forklift already moved the load to the next step.
   */
  expectedVersion: z.number().int().min(1),
  command: loadCommandSchema,
});

export type LoadCommandRequest = z.infer<typeof loadCommandRequestSchema>;

export type LoadCommandResult = {
  loadId: string;
  code: string;
  version: number;
  events: string[];
  replayed: boolean;
};

/**
 * Executes one command on one load:
 * idempotency → row lock → stale-version check → domain decision → persist events + projection.
 */
export async function executeLoadCommand(
  deps: Deps,
  actor: Actor,
  rawRequest: unknown,
): Promise<LoadCommandResult> {
  const parsed = loadCommandRequestSchema.safeParse(rawRequest);
  if (!parsed.success) {
    throw new DomainError("INVALID_INPUT", "Datos incompletos o inválidos. Revisa la captura.", {
      issues: parsed.error.issues,
    });
  }
  const req = parsed.data;
  const code = parseScannedCode(req.loadCode);
  if (!code)
    throw new DomainError("INVALID_INPUT", `"${req.loadCode}" no es un código de carga válido.`);

  const ctx = makeCtx(deps);
  const { result, replayed } = await deps.db.$transaction(
    (tx) =>
      withIdempotency(
        tx,
        {
          clientActionId: req.clientActionId,
          userId: actor.userId,
          actionType: req.command.type,
          request: { code, command: req.command },
        },
        async () => {
          const { before, decision } = await runLoadCommandInTx(tx, actor, ctx, {
            code,
            expectedVersion: req.expectedVersion,
            command: req.command,
            clientActionId: req.clientActionId,
          });
          return {
            loadId: before.id,
            code,
            version: decision.state.version,
            events: decision.events.map((e) => e.type),
          };
        },
      ),
    TX_OPTIONS,
  );
  return { ...result, replayed };
}

/**
 * Locks one load, checks the expected version (null = caller already guarantees freshness,
 * e.g. a shipment confirmation), decides the command and persists it. Runs inside the
 * caller's transaction so bigger use cases can combine several loads atomically.
 */
export async function runLoadCommandInTx(
  tx: Tx,
  actor: Actor,
  ctx: Ctx,
  input: {
    code: string;
    expectedVersion: number | null;
    command: LoadCommand;
    clientActionId: string;
  },
) {
  const locked = await lockLoadByCode(tx, input.code);
  if (input.expectedVersion !== null && input.expectedVersion !== locked.version) {
    throw new DomainError(
      "STALE_STATE",
      `La carga ${input.code} cambió mientras la veías. Revisa la información actualizada y confirma de nuevo.`,
      { expectedVersion: input.expectedVersion, actualVersion: locked.version },
    );
  }
  const before = await readLoadSnapshot(tx, locked.id);
  const command = await withCatalogReason(tx, before, input.command);
  const decision = handleLoadCommand(before, command, actor, ctx);
  const first = decision.events[0];
  // BR-27: print and reprint are distinct audit actions.
  const action =
    first?.type === "TICKET_PRINTED"
      ? first.payload.reprint
        ? "TICKET_REPRINT"
        : "TICKET_PRINT"
      : input.command.type;
  const eventIds = await persistDecision(tx, {
    before,
    after: decision.state,
    events: decision.events,
    actor,
    action,
    clientActionId: input.clientActionId,
    now: ctx.now,
  });
  return { before, decision, eventIds };
}
