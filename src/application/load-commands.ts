import { z } from "zod";
import { DomainError } from "@/domain/errors";
import { parseScannedCode } from "@/domain/ids";
import { handleLoadCommand, type LoadCommand } from "@/domain/load/commands";
import type { Actor } from "@/domain/load/snapshot";
import { withIdempotency } from "@/infrastructure/db/idempotency";
import {
  lockLoadByCode,
  persistDecision,
  readLoadSnapshot,
} from "@/infrastructure/db/load-repository";
import { TX_OPTIONS, makeCtx, type Deps } from "./deps";

const text = (max: number) => z.string().trim().max(max);

export const loadCommandSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("CONFIRM_CYCLE") }),
  z.object({
    type: z.literal("CHANGE_QUANTITY"),
    newQuantity: z.number().int().min(0).max(1_000_000),
    reason: text(500).nullish(),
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
  z.object({ type: z.literal("PLACE_HOLD"), reason: text(200), comment: text(1000).nullish() }),
  z.object({ type: z.literal("RELEASE_HOLD"), holdId: z.uuid(), comment: text(1000) }),
  z.object({ type: z.literal("APPROVE_RCV"), comment: text(1000).nullish() }),
  z.object({ type: z.literal("REJECT_RCV"), reason: text(500) }),
  z.object({ type: z.literal("ENTER_WAREHOUSE") }),
  z.object({
    type: z.literal("RECORD_TICKET_PRINT"),
    copies: z.number().int().min(1).max(10),
    format: text(40),
    reprint: z.boolean(),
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
          const locked = await lockLoadByCode(tx, code);
          if (req.expectedVersion !== locked.version) {
            throw new DomainError(
              "STALE_STATE",
              `La carga ${code} cambió mientras la veías. Revisa la información actualizada y confirma de nuevo.`,
              { expectedVersion: req.expectedVersion, actualVersion: locked.version },
            );
          }
          const before = await readLoadSnapshot(tx, locked.id);
          const decision = handleLoadCommand(before, req.command, actor, ctx);
          await persistDecision(tx, {
            before,
            after: decision.state,
            events: decision.events,
            actor,
            action: req.command.type,
            clientActionId: req.clientActionId,
            now: ctx.now,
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
