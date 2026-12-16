import { z } from "zod";
import { DomainError } from "@/domain/errors";
import { parseScannedCode } from "@/domain/ids";
import { purgeDateOf, TRASH_RETENTION_DAYS } from "@/domain/load/trash";
import { assertCan } from "@/domain/permissions";
import type { Actor } from "@/domain/load/snapshot";
import { verifyPassword } from "@/infrastructure/auth/password";
import { withIdempotency } from "@/infrastructure/db/idempotency";
import type { Tx } from "@/infrastructure/db/types";
import type { PrismaClient } from "@/generated/prisma/client";
import { TX_OPTIONS, makeCtx, type Deps } from "./deps";
import { runLoadCommandInTx } from "./load-commands";

/**
 * BR-45 load trash. ADMIN/SUPERADMIN send a load WITHOUT activity to the trash (password + reason);
 * it disappears from every list, count and statistic, can be restored during
 * TRASH_RETENTION_DAYS and is then purged for good. "Eliminar ya" purges it earlier (password).
 * A purge leaves exactly one audit_log line (LOAD_PURGED); the load code is never reused.
 */

const PASSWORD_MAX_FAILURES = 5;
const PASSWORD_WINDOW_MS = 15 * 60 * 1000;

const password = z.string().min(1, "Escribe tu contraseña.").max(200);

const trashSchema = z.object({
  clientActionId: z.uuid(),
  loadCode: z.string().min(1).max(40),
  expectedVersion: z.number().int().min(1),
  reason: z.string().trim().min(1, "Escribe el motivo.").max(500),
  password,
});
const restoreSchema = z.object({
  clientActionId: z.uuid(),
  loadCode: z.string().min(1).max(40),
  expectedVersion: z.number().int().min(1),
  comment: z.string().trim().max(1000).nullish(),
});
const purgeSchema = z.object({
  clientActionId: z.uuid(),
  loadCode: z.string().min(1).max(40),
  password,
});

function parse<T>(schema: z.ZodType<T>, raw: unknown): T {
  const r = schema.safeParse(raw);
  if (!r.success) {
    throw new DomainError("INVALID_INPUT", r.error.issues[0]?.message ?? "Datos inválidos.", {
      issues: r.error.issues,
    });
  }
  return r.data;
}

function loadCodeOf(raw: string): string {
  const code = parseScannedCode(raw);
  if (!code) throw new DomainError("INVALID_INPUT", `"${raw}" no es un código de carga válido.`);
  return code;
}

/**
 * The acting user must type their own password. Failures are audited and, after
 * PASSWORD_MAX_FAILURES in PASSWORD_WINDOW_MS, refused without checking (brute-force brake).
 */
export async function assertActorPassword(deps: Deps, actor: Actor, typed: string, purpose: string) {
  const { db } = deps;
  const now = makeCtx(deps).now;
  const failures = await db.auditLog.count({
    where: {
      action: "TRASH_PASSWORD_FAILED",
      entityType: "user",
      entityId: actor.userId,
      createdAt: { gte: new Date(now.getTime() - PASSWORD_WINDOW_MS) },
    },
  });
  if (failures >= PASSWORD_MAX_FAILURES) {
    throw new DomainError(
      "FORBIDDEN",
      "Demasiados intentos con contraseña incorrecta. Espera 15 minutos e intenta de nuevo.",
    );
  }
  const user = await db.user.findUnique({
    where: { id: actor.userId },
    select: { passwordHash: true, active: true },
  });
  if (user?.active && (await verifyPassword(typed, user.passwordHash))) return;
  await db.auditLog.create({
    data: {
      actorId: actor.userId,
      action: "TRASH_PASSWORD_FAILED",
      entityType: "user",
      entityId: actor.userId,
      metadata: { purpose, role: actor.role, ...deps.auditMetadata },
      createdAt: now,
    },
  });
  throw new DomainError("FORBIDDEN", "Contraseña incorrecta.");
}

export type TrashResult = { code: string; version: number; purgeAt: string };

/** Sends a load without activity to the trash. */
export async function trashLoadUseCase(
  deps: Deps,
  actor: Actor,
  raw: unknown,
): Promise<TrashResult> {
  assertCan(actor.role, "load.trash");
  const req = parse(trashSchema, raw);
  const code = loadCodeOf(req.loadCode);
  await assertActorPassword(deps, actor, req.password, `trash ${code}`);
  const ctx = makeCtx(deps);
  const { result } = await deps.db.$transaction(
    (tx) =>
      withIdempotency(
        tx,
        {
          clientActionId: req.clientActionId,
          userId: actor.userId,
          actionType: "TRASH_LOAD",
          request: { code, reason: req.reason },
        },
        async () => {
          const { decision } = await runLoadCommandInTx(tx, actor, ctx, {
            code,
            expectedVersion: req.expectedVersion,
            command: { type: "TRASH_LOAD", reason: req.reason },
            clientActionId: req.clientActionId,
          });
          return {
            code,
            version: decision.state.version,
            purgeAt: purgeDateOf(ctx.now).toISOString(),
          };
        },
      ),
    TX_OPTIONS,
  );
  return result;
}

/** Brings a load back from the trash (no password: it undoes, it does not destroy). */
export async function restoreLoadUseCase(
  deps: Deps,
  actor: Actor,
  raw: unknown,
): Promise<{ code: string; version: number }> {
  assertCan(actor.role, "load.trash");
  const req = parse(restoreSchema, raw);
  const code = loadCodeOf(req.loadCode);
  const ctx = makeCtx(deps);
  const { result } = await deps.db.$transaction(
    (tx) =>
      withIdempotency(
        tx,
        {
          clientActionId: req.clientActionId,
          userId: actor.userId,
          actionType: "RESTORE_LOAD",
          request: { code },
        },
        async () => {
          const { decision } = await runLoadCommandInTx(tx, actor, ctx, {
            code,
            expectedVersion: req.expectedVersion,
            command: { type: "RESTORE_LOAD", comment: req.comment ?? null },
            clientActionId: req.clientActionId,
          });
          return { code, version: decision.state.version };
        },
      ),
    TX_OPTIONS,
  );
  return result;
}

/** "Eliminar ya": purges a load in the trash before its date (password). */
export async function purgeLoadUseCase(
  deps: Deps,
  actor: Actor,
  raw: unknown,
): Promise<{ code: string }> {
  assertCan(actor.role, "load.trash");
  const req = parse(purgeSchema, raw);
  const code = loadCodeOf(req.loadCode);
  await assertActorPassword(deps, actor, req.password, `purge ${code}`);
  const ctx = makeCtx(deps);
  const { result } = await deps.db.$transaction(
    (tx) =>
      withIdempotency(
        tx,
        {
          clientActionId: req.clientActionId,
          userId: actor.userId,
          actionType: "PURGE_LOAD",
          request: { code },
        },
        async () => {
          const rows = await tx.$queryRaw<{ id: string }[]>`
            SELECT id FROM load WHERE code = ${code} FOR UPDATE`;
          if (!rows.length) throw new DomainError("NOT_FOUND", `No existe la carga ${code}.`);
          await purgeInTx(tx, rows[0].id, actor, ctx.now, "MANUAL", deps.auditMetadata);
          return { code };
        },
      ),
    TX_OPTIONS,
  );
  return result;
}

/**
 * Deletes a trashed load, its frozen steps and its events, leaving one LOAD_PURGED audit line.
 * The database refuses it unless the load is in the trash and has no activity
 * (load_purge_guard, migration 20261214120000_load_trash). Caller holds the row lock.
 */
async function purgeInTx(
  tx: Tx,
  loadId: string,
  actor: Actor | null,
  now: Date,
  mode: "MANUAL" | "AUTOMATIC",
  auditMetadata?: Record<string, unknown>,
) {
  const load = await tx.load.findUniqueOrThrow({
    where: { id: loadId },
    include: {
      product: { select: { partNumber: true } },
      shopOrder: { select: { number: true } },
      _count: { select: { events: true } },
    },
  });
  if (!load.trashedAt) {
    throw new DomainError(
      "INVALID_STATE",
      `La carga ${load.code} no está en el basurero; solo se eliminan cargas del basurero.`,
    );
  }
  await tx.$executeRaw`SELECT set_config('atlas.purge_load_id', ${loadId}, true)`;
  await tx.loadEvent.deleteMany({ where: { loadId } });
  await tx.loadRouteStep.deleteMany({ where: { loadId } });
  await tx.load.delete({ where: { id: loadId } });
  await tx.$executeRaw`SELECT set_config('atlas.purge_load_id', '', true)`;
  await tx.auditLog.create({
    data: {
      actorId: actor?.userId ?? null,
      action: "LOAD_PURGED",
      entityType: "load",
      entityId: loadId,
      before: {
        code: load.code,
        partNumber: load.product.partNumber,
        shopOrder: load.shopOrder.number,
        quantity: load.quantity,
        createdAt: load.createdAt.toISOString(),
        createdById: load.createdById,
        trashedAt: load.trashedAt.toISOString(),
        trashedById: load.trashedById,
        trashReason: load.trashReason,
        events: load._count.events,
      },
      metadata: {
        code: load.code,
        mode,
        retentionDays: TRASH_RETENTION_DAYS,
        ...(actor ? { role: actor.role } : {}),
        ...auditMetadata,
      },
      createdAt: now,
    },
  });
}

/**
 * Purges every load whose TRASH_RETENTION_DAYS are over (automatic, no user). Safe to call often
 * and from several processes: each load is locked and re-checked in its own transaction.
 */
export async function purgeExpiredTrash(deps: Deps): Promise<string[]> {
  const now = makeCtx(deps).now;
  const limit = new Date(now.getTime() - TRASH_RETENTION_DAYS * 24 * 60 * 60 * 1000);
  const due = await deps.db.load.findMany({
    where: { trashedAt: { lte: limit } },
    select: { id: true, code: true },
  });
  const purged: string[] = [];
  for (const d of due) {
    try {
      await deps.db.$transaction(async (tx) => {
        const rows = await tx.$queryRaw<{ id: string }[]>`
          SELECT id FROM load WHERE id = ${d.id}::uuid AND trashed_at <= ${limit} FOR UPDATE`;
        if (!rows.length) return; // restored or already purged meanwhile
        await purgeInTx(tx, d.id, null, now, "AUTOMATIC", deps.auditMetadata);
        purged.push(d.code);
      }, TX_OPTIONS);
    } catch (e) {
      console.error(`[trash] no se pudo eliminar ${d.code}`, e);
    }
  }
  return purged;
}

export type TrashRow = {
  code: string;
  version: number;
  partNumber: string;
  shopOrder: string;
  quantity: number;
  createdAt: Date;
  createdBy: string;
  trashedAt: Date;
  trashedBy: string;
  reason: string;
  purgeAt: Date;
};

/** Loads in the trash, the next to be purged first. */
export async function listTrash(db: PrismaClient): Promise<TrashRow[]> {
  const rows = await db.load.findMany({
    where: { trashedAt: { not: null } },
    orderBy: { trashedAt: "asc" },
    include: {
      product: { select: { partNumber: true } },
      shopOrder: { select: { number: true } },
    },
  });
  const ids = new Set(rows.flatMap((r) => [r.createdById, r.trashedById!]));
  const users = await db.user.findMany({
    where: { id: { in: [...ids] } },
    select: { id: true, displayName: true },
  });
  const name = (id: string | null) => users.find((u) => u.id === id)?.displayName ?? "—";
  return rows.map((r) => ({
    code: r.code,
    version: r.version,
    partNumber: r.product.partNumber,
    shopOrder: r.shopOrder.number,
    quantity: r.quantity,
    createdAt: r.createdAt,
    createdBy: name(r.createdById),
    trashedAt: r.trashedAt!,
    trashedBy: name(r.trashedById),
    reason: r.trashReason ?? "",
    purgeAt: purgeDateOf(r.trashedAt!),
  }));
}
