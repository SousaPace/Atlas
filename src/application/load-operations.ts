import { z } from "zod";
import { DomainError } from "@/domain/errors";
import { nextDerivedCode, parseScannedCode, reworkChildPrefix } from "@/domain/ids";
import { linkLoads, splitForRework } from "@/domain/load/multi";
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
import { resolveCatalogReason } from "./reasons";
import { runLoadCommandInTx } from "./load-commands";

const code = z.string().trim().min(1).max(60);
const text = (max: number) => z.string().trim().max(max);

function parse<T>(schema: z.ZodType<T>, raw: unknown): T {
  const r = schema.safeParse(raw);
  if (!r.success) {
    throw new DomainError("INVALID_INPUT", "Datos incompletos o inválidos. Revisa la captura.", {
      issues: r.error.issues,
    });
  }
  return r.data;
}

function loadCode(raw: string): string {
  const c = parseScannedCode(raw);
  if (!c) throw new DomainError("INVALID_INPUT", `"${raw}" no es un código de carga válido.`);
  return c;
}

// ───────────────────────── Link (FORKLIFT) ─────────────────────────

export const linkRequestSchema = z.object({
  clientActionId: z.uuid(),
  sourceCode: code,
  sourceVersion: z.number().int().min(1),
  targetCode: code,
  targetVersion: z.number().int().min(1),
  quantity: z.number().int().min(1).max(1_000_000),
});

export async function linkLoadsUseCase(deps: Deps, actor: Actor, raw: unknown) {
  assertCan(actor.role, "load.link");
  const req = parse(linkRequestSchema, raw);
  const source = loadCode(req.sourceCode);
  const target = loadCode(req.targetCode);
  if (source === target) {
    throw new DomainError(
      "INVALID_INPUT",
      "Escaneaste la misma carga dos veces. Escanea la carga destino.",
    );
  }
  const ctx = makeCtx(deps);
  const { result, replayed } = await deps.db.$transaction(
    (tx) =>
      withIdempotency(
        tx,
        {
          clientActionId: req.clientActionId,
          userId: actor.userId,
          actionType: "LINK_LOADS",
          request: { ...req, source, target },
        },
        async () => {
          const locked = await lockLoads(tx, [
            { code: source, expectedVersion: req.sourceVersion },
            { code: target, expectedVersion: req.targetVersion },
          ]);
          const a = await readLoadSnapshot(tx, locked.get(source)!.id);
          const b = await readLoadSnapshot(tx, locked.get(target)!.id);
          const r = linkLoads(a, b, req.quantity, actor, ctx);
          await persistDecision(tx, {
            before: a,
            after: r.source.state,
            events: r.source.events,
            actor,
            action: "LINK_LOADS",
            clientActionId: req.clientActionId,
            now: ctx.now,
          });
          const targetEvents = await persistDecision(tx, {
            before: b,
            after: r.target.state,
            events: r.target.events,
            actor,
            action: "LINK_LOADS",
            clientActionId: req.clientActionId,
            now: ctx.now,
          });
          await insertLineage(tx, r.lineage, targetEvents[0], ctx.now);
          return {
            source: {
              code: source,
              quantity: r.source.state.quantity,
              closed: r.source.state.workflowState === "CLOSED",
            },
            target: {
              code: target,
              quantity: r.target.state.quantity,
              revision: r.target.state.revision,
            },
          };
        },
      ),
    TX_OPTIONS,
  );
  return { ...result, replayed };
}

// ───────────────────────── Rework (QUALITY / ADMIN) ─────────────────────────

export const reworkRequestSchema = z.object({
  clientActionId: z.uuid(),
  loadCode: code,
  expectedVersion: z.number().int().min(1),
  quantity: z.number().int().min(1).max(1_000_000),
  /** BR-39: catalog reason (label filled from the catalog) + free comment. */
  reason: text(500).default(""),
  reasonId: z.uuid().nullish(),
  comment: text(1000).nullish(),
  returnToPosition: z.number().int().min(1),
});

/**
 * Whole load → REWORK steps on the same load (BR-04).
 * Part of the load → child load LOAD-…-Rn with its own ticket, linked by genealogy (BR-04b).
 */
export async function reworkUseCase(deps: Deps, actor: Actor, raw: unknown) {
  assertCan(actor.role, "rework.start");
  const req = parse(reworkRequestSchema, raw);
  const codeValue = loadCode(req.loadCode);
  const ctx = makeCtx(deps);
  const { result, replayed } = await deps.db.$transaction(
    (tx) =>
      withIdempotency(
        tx,
        {
          clientActionId: req.clientActionId,
          userId: actor.userId,
          actionType: "REWORK",
          request: { ...req, codeValue },
        },
        async () => {
          const locked = await lockLoads(tx, [
            { code: codeValue, expectedVersion: req.expectedVersion },
          ]);
          const parent = await readLoadSnapshot(tx, locked.get(codeValue)!.id);

          if (req.quantity === parent.quantity) {
            const { decision } = await runLoadCommandInTx(tx, actor, ctx, {
              code: codeValue,
              expectedVersion: null, // already checked under the same lock
              command: {
                type: "START_REWORK",
                quantity: req.quantity,
                reason: req.reason,
                reasonId: req.reasonId,
                comment: req.comment,
                returnToPosition: req.returnToPosition,
              },
              clientActionId: req.clientActionId,
            });
            return {
              mode: "FULL" as const,
              loadCode: codeValue,
              childCode: null,
              version: decision.state.version,
            };
          }

          const prefix = reworkChildPrefix(parent.code);
          const childCode = nextDerivedCode(prefix, await codesWithPrefix(tx, prefix));
          const catalog = await resolveCatalogReason(tx, "REWORK", req);
          const r = splitForRework(
            parent,
            { ...req, reason: catalog.reason ?? "", reasonId: catalog.reasonId, childCode },
            actor,
            ctx,
          );
          const parentRow = await tx.load.findUniqueOrThrow({
            where: { id: parent.id },
            select: { shopOrderId: true, routeVersionId: true },
          });
          await persistDecision(tx, {
            before: parent,
            after: r.parent.state,
            events: r.parent.events,
            actor,
            action: "REWORK_SPLIT",
            clientActionId: req.clientActionId,
            now: ctx.now,
          });
          const childEvents = await insertDerivedLoad(tx, {
            initial: r.child.initialState,
            final: r.child.state,
            events: r.child.events,
            shopOrderId: parentRow.shopOrderId,
            routeVersionId: parentRow.routeVersionId,
            actor,
            action: "CREATE_REWORK_CHILD",
            clientActionId: req.clientActionId,
            now: ctx.now,
            metadata: { parentCode: parent.code, quantity: req.quantity, reason: catalog.reason },
          });
          await insertLineage(tx, r.lineage, childEvents[0], ctx.now);
          return {
            mode: "SPLIT" as const,
            loadCode: codeValue,
            childCode,
            version: r.parent.state.version,
          };
        },
      ),
    TX_OPTIONS,
  );
  return { ...result, replayed };
}

// ───────────────────────── PN correction (ADMIN, BR-11) ─────────────────────────

export const correctPnSchema = z.object({
  clientActionId: z.uuid(),
  loadCode: code,
  expectedVersion: z.number().int().min(1),
  partNumber: z.string().trim().min(1).max(60),
  reason: text(500),
});

/** Changes the identification only. The frozen route is left intact on purpose. */
export async function correctPartNumberUseCase(deps: Deps, actor: Actor, raw: unknown) {
  assertCan(actor.role, "pn.correct");
  const req = parse(correctPnSchema, raw);
  const codeValue = loadCode(req.loadCode);
  const ctx = makeCtx(deps);
  const { result, replayed } = await deps.db.$transaction(
    (tx) =>
      withIdempotency(
        tx,
        {
          clientActionId: req.clientActionId,
          userId: actor.userId,
          actionType: "CORRECT_PART_NUMBER",
          request: { ...req, codeValue },
        },
        async () => {
          const product = await tx.product.findUnique({ where: { partNumber: req.partNumber } });
          if (!product)
            throw new DomainError("NOT_FOUND", `No existe el número de parte ${req.partNumber}.`);
          const { decision } = await runLoadCommandInTx(tx, actor, ctx, {
            code: codeValue,
            expectedVersion: req.expectedVersion,
            command: {
              type: "CORRECT_PART_NUMBER",
              toProductId: product.id,
              toPartNumber: product.partNumber,
              toProductActive: product.active,
              reason: req.reason,
            },
            clientActionId: req.clientActionId,
          });
          return {
            loadCode: codeValue,
            partNumber: decision.state.partNumber,
            version: decision.state.version,
          };
        },
      ),
    TX_OPTIONS,
  );
  return { ...result, replayed };
}
