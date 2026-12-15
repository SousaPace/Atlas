import { z } from "zod";
import { DomainError } from "@/domain/errors";
import type { Actor } from "@/domain/load/snapshot";
import { assertCan } from "@/domain/permissions";
import { DEFAULT_SHIFT_SCHEDULE, plantDateOf } from "@/domain/shifts";
import { missingFields, suggestPlaces, type BoxData } from "@/domain/warehouse/box";
import { misplaced, warehouseLocations, type BoxKind } from "@/domain/warehouse/places";
import { validateBox, type BoxInput, type RouteStepRef } from "@/domain/warehouse/validate";
import type { PrismaClient, WarehouseBox } from "@/generated/prisma/client";
import { withIdempotency } from "@/infrastructure/db/idempotency";
import type { Tx } from "@/infrastructure/db/types";
import { TX_OPTIONS, makeCtx, type Deps } from "./deps";
import { cleanScannedText } from "@/domain/ids";

/**
 * FG / WIP warehouse use cases (docs/WAREHOUSE.md): capture of 1–100 identical boxes, edit,
 * relocation, logical removal with reason, history per box, suggestions, and the read contract
 * Argos consumes (GET /api/integracion/almacen/v1). Every change writes one
 * warehouse_box_movement row per box with the fields before and after.
 */

type Db = PrismaClient | Tx;

const day = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null);
const toDate = (s: string | null) => (s ? new Date(`${s}T00:00:00.000Z`) : null);

export function boxData(b: WarehouseBox): BoxData {
  return {
    kind: b.kind,
    partNumber: b.partNumber,
    wipStepCode: b.wipStepCode,
    wipStepSeq: b.wipStepSeq,
    rack: b.rack,
    side: b.side,
    position: b.position,
    pieces: b.pieces,
    addedOn: day(b.addedOn),
    shopOrder: b.shopOrder,
    shopOrderDate: day(b.shopOrderDate),
  };
}

export function dataColumns(v: BoxData) {
  return {
    kind: v.kind,
    partNumber: v.partNumber,
    wipStepCode: v.wipStepCode,
    wipStepSeq: v.wipStepSeq,
    rack: v.rack,
    side: v.side,
    position: v.position,
    pieces: v.pieces,
    addedOn: toDate(v.addedOn),
    shopOrder: v.shopOrder,
    shopOrderDate: toDate(v.shopOrderDate),
  };
}

const json = (v: unknown) => JSON.parse(JSON.stringify(v));

function parse<T>(schema: z.ZodType<T>, raw: unknown): T {
  const r = schema.safeParse(raw);
  if (!r.success) {
    throw new DomainError("INVALID_INPUT", "Datos inválidos.", { issues: r.error.issues });
  }
  return r.data;
}

/** Steps of the part's CURRENT Atlas route; [] when the part or its route is not in Atlas. */
export async function routeStepsOf(db: Db, partNumber: string | null): Promise<RouteStepRef[]> {
  if (!partNumber) return [];
  const version = await db.productRouteVersion.findFirst({
    where: { isCurrent: true, product: { partNumber } },
    include: { steps: { include: { process: true }, orderBy: { sequence: "asc" } } },
  });
  return version?.steps.map((s) => ({ sequence: s.sequence, processCode: s.process.code })) ?? [];
}

/** Serializes captures into one rack position so two people cannot overfill it. */
export async function lockPosition(tx: Tx, v: Pick<BoxData, "rack" | "side" | "position">) {
  if (v.position === null) return;
  const key = `warehouse:${v.rack}|${v.side}|${v.position}`;
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${key}))`;
}

export async function occupiedAt(
  tx: Db,
  v: Pick<BoxData, "rack" | "side" | "position">,
  excludeId?: string,
): Promise<number> {
  if (v.position === null) return 0;
  return tx.warehouseBox.count({
    where: {
      rack: v.rack,
      side: v.side,
      position: v.position,
      removedAt: null,
      ...(excludeId ? { id: { not: excludeId } } : {}),
    },
  });
}

function throwInvalid(errors: string[]): never {
  throw new DomainError("INVALID_INPUT", errors.join(" "), { errors });
}

const typed = z.string().trim().max(200).default("");
const boxInputSchema = z.object({
  kind: z.string(),
  partNumber: typed.transform((v) => cleanScannedText(v)),
  wipStep: typed,
  rack: typed,
  side: typed,
  position: typed,
  pieces: typed,
  addedOn: typed,
  shopOrder: typed,
  shopOrderDate: typed,
});

// ───────────────────────────── commands ─────────────────────────────

export const createBoxesSchema = boxInputSchema.extend({
  clientActionId: z.uuid(),
  copies: z.number().int(),
});

/** Captures 1–100 identical boxes (same data, same place). */
export async function createWarehouseBoxes(deps: Deps, actor: Actor, raw: unknown) {
  assertCan(actor.role, "warehouse.boxes.manage");
  const req = parse(createBoxesSchema, raw);
  const ctx = makeCtx(deps);
  const today = plantDateOf(ctx.now, DEFAULT_SHIFT_SCHEDULE.timeZone);
  const { result } = await deps.db.$transaction(
    (tx) =>
      withIdempotency(
        tx,
        {
          clientActionId: req.clientActionId,
          userId: actor.userId,
          actionType: "WAREHOUSE_BOXES_CREATE",
          request: req,
        },
        async () => {
          const input: BoxInput = { ...req };
          const routeSteps = await routeStepsOf(tx, input.partNumber.trim() || null);
          // Lock before counting so a concurrent capture to the same position waits.
          const pre = validateBox(input, { routeSteps, today, occupied: 0 });
          if ("errors" in pre) throwInvalid(pre.errors);
          await lockPosition(tx, pre.value);
          const checked = validateBox(input, {
            routeSteps,
            today,
            occupied: await occupiedAt(tx, pre.value),
          });
          if ("errors" in checked) throwInvalid(checked.errors);
          const { copies, ...value } = checked.value;
          const ids: string[] = [];
          for (let i = 0; i < copies; i++) {
            const box = await tx.warehouseBox.create({
              data: {
                id: ctx.newId(),
                ...dataColumns(value),
                createdAt: ctx.now,
                createdById: actor.userId,
              },
            });
            await tx.warehouseBoxMovement.create({
              data: {
                boxId: box.id,
                type: "CREATE",
                occurredAt: ctx.now,
                actorId: actor.userId,
                actorRole: actor.role,
                after: json(value),
              },
            });
            ids.push(box.id);
          }
          return { ids };
        },
      ),
    TX_OPTIONS,
  );
  return result;
}

async function lockBox(tx: Tx, id: string, version: number) {
  await tx.$queryRaw`SELECT id FROM warehouse_box WHERE id = ${id}::uuid FOR UPDATE`;
  const box = await tx.warehouseBox.findUnique({ where: { id } });
  if (!box) throw new DomainError("NOT_FOUND", "La caja no existe.");
  if (box.removedAt) throw new DomainError("INVALID_STATE", "La caja ya fue dada de baja.");
  if (box.version !== version) {
    throw new DomainError(
      "STALE_STATE",
      "Otra persona cambió esta caja mientras la editabas. Actualiza la pantalla y vuelve a intentarlo.",
      { expected: version, actual: box.version },
    );
  }
  return box;
}

export const editBoxSchema = boxInputSchema.extend({
  clientActionId: z.uuid(),
  id: z.uuid(),
  version: z.number().int(),
});

/** Changes a box's data and/or place. A change of rack, side or position is a MOVE. */
export async function editWarehouseBox(deps: Deps, actor: Actor, raw: unknown) {
  assertCan(actor.role, "warehouse.boxes.manage");
  const req = parse(editBoxSchema, raw);
  const ctx = makeCtx(deps);
  const today = plantDateOf(ctx.now, DEFAULT_SHIFT_SCHEDULE.timeZone);
  const { result } = await deps.db.$transaction(
    (tx) =>
      withIdempotency(
        tx,
        {
          clientActionId: req.clientActionId,
          userId: actor.userId,
          actionType: "WAREHOUSE_BOX_EDIT",
          request: req,
        },
        async () => {
          const box = await lockBox(tx, req.id, req.version);
          const before = boxData(box);
          const input: BoxInput = { ...req, copies: 1 };
          const routeSteps = await routeStepsOf(tx, input.partNumber.trim() || null);
          const pre = validateBox(input, { routeSteps, today, occupied: 0 });
          if ("errors" in pre) throwInvalid(pre.errors);
          await lockPosition(tx, pre.value);
          const checked = validateBox(input, {
            routeSteps,
            today,
            occupied: await occupiedAt(tx, pre.value, box.id),
          });
          if ("errors" in checked) throwInvalid(checked.errors);
          const { copies: _copies, ...after } = checked.value;
          if (JSON.stringify(after) === JSON.stringify(before))
            return { id: box.id, changed: false };
          const moved =
            after.rack !== before.rack ||
            after.side !== before.side ||
            after.position !== before.position;
          await tx.warehouseBox.update({
            where: { id: box.id },
            data: {
              ...dataColumns(after),
              version: { increment: 1 },
              updatedAt: ctx.now,
              updatedById: actor.userId,
            },
          });
          await tx.warehouseBoxMovement.create({
            data: {
              boxId: box.id,
              type: moved ? "MOVE" : "EDIT",
              occurredAt: ctx.now,
              actorId: actor.userId,
              actorRole: actor.role,
              before: json(before),
              after: json(after),
            },
          });
          return { id: box.id, changed: true };
        },
      ),
    TX_OPTIONS,
  );
  return result;
}

export const removeBoxSchema = z.object({
  clientActionId: z.uuid(),
  id: z.uuid(),
  version: z.number().int(),
  reason: z.string().trim().max(500),
});

/** Logical removal: the row stays, with who, when and why. */
export async function removeWarehouseBox(deps: Deps, actor: Actor, raw: unknown) {
  assertCan(actor.role, "warehouse.boxes.manage");
  const req = parse(removeBoxSchema, raw);
  if (!req.reason) throw new DomainError("INVALID_INPUT", "Escribe el motivo de la baja.");
  const ctx = makeCtx(deps);
  const { result } = await deps.db.$transaction(
    (tx) =>
      withIdempotency(
        tx,
        {
          clientActionId: req.clientActionId,
          userId: actor.userId,
          actionType: "WAREHOUSE_BOX_REMOVE",
          request: req,
        },
        async () => {
          const box = await lockBox(tx, req.id, req.version);
          await tx.warehouseBox.update({
            where: { id: box.id },
            data: {
              version: { increment: 1 },
              removedAt: ctx.now,
              removedReason: req.reason,
              removedById: actor.userId,
            },
          });
          await tx.warehouseBoxMovement.create({
            data: {
              boxId: box.id,
              type: "REMOVE",
              occurredAt: ctx.now,
              actorId: actor.userId,
              actorRole: actor.role,
              before: json(boxData(box)),
              reason: req.reason,
            },
          });
          return { id: box.id };
        },
      ),
    TX_OPTIONS,
  );
  return result;
}

// ───────────────────────────── queries ─────────────────────────────

export type BoxView = BoxData & {
  id: string;
  legacyArgosId: number | null;
  /** BR-47: FG load whose pieces this box holds (null = captured without a load). */
  loadCode: string | null;
  version: number;
  missingFields: string[];
  misplaced: string | null;
  createdAt: string;
  updatedAt: string | null;
};

function view(b: WarehouseBox & { load?: { code: string } | null }): BoxView {
  const d = boxData(b);
  return {
    ...d,
    id: b.id,
    legacyArgosId: b.legacyArgosId === null ? null : Number(b.legacyArgosId),
    loadCode: b.load?.code ?? null,
    version: b.version,
    missingFields: missingFields(d),
    misplaced: misplaced(d),
    createdAt: b.createdAt.toISOString(),
    updatedAt: b.updatedAt?.toISOString() ?? null,
  };
}

const PLACE_ORDER = [
  { rack: "asc" },
  { side: "asc" },
  { position: "asc" },
  { partNumber: "asc" },
  { createdAt: "asc" },
] as const;

/** Active boxes (not removed), in place order. */
export async function listWarehouseBoxes(db: Db): Promise<BoxView[]> {
  const rows = await db.warehouseBox.findMany({
    where: { removedAt: null },
    orderBy: [...PLACE_ORDER],
    include: { load: { select: { code: true } } },
  });
  return rows.map(view);
}

export async function warehouseSuggestions(db: Db, kind: BoxKind, partNumber: string | null) {
  const boxes = await db.warehouseBox.findMany({
    where: { removedAt: null, position: { not: null } },
    select: { rack: true, side: true, position: true, partNumber: true },
  });
  return suggestPlaces(kind, partNumber, boxes);
}

export type MovementView = {
  id: string;
  type: "IMPORT" | "CREATE" | "EDIT" | "MOVE" | "REMOVE";
  occurredAt: string;
  actor: string | null;
  before: BoxData | null;
  after: BoxData | null;
  reason: string | null;
};

/** One box with its whole history, newest first. Removed boxes included. */
export async function warehouseBoxHistory(db: Db, id: string) {
  const box = await db.warehouseBox.findUnique({
    where: { id },
    include: { movements: { orderBy: { id: "desc" } }, load: { select: { code: true } } },
  });
  if (!box) return null;
  const actorIds = [...new Set(box.movements.map((m) => m.actorId).filter((x) => x !== null))];
  const users = await db.user.findMany({
    where: { id: { in: actorIds } },
    select: { id: true, displayName: true },
  });
  const name = new Map(users.map((u) => [u.id, u.displayName]));
  return {
    box: {
      ...view(box),
      removedAt: box.removedAt?.toISOString() ?? null,
      removedReason: box.removedReason,
    },
    movements: box.movements.map((m): MovementView => ({
      id: String(m.id),
      type: m.type,
      occurredAt: m.occurredAt.toISOString(),
      actor: m.actorId ? (name.get(m.actorId) ?? m.actorId) : null,
      before: (m.before as BoxData | null) ?? null,
      after: (m.after as BoxData | null) ?? null,
      reason: m.reason,
    })),
  };
}

// ─────────────────────── read contract v1 (Argos) ───────────────────────

export type WarehouseContractV1 = {
  version: 1;
  source: "ATLAS";
  generatedAt: string;
  totals: {
    boxes: number;
    wip: number;
    fg: number;
    pieces: number;
    misplaced: number;
    incomplete: number;
  };
  locations: ReturnType<typeof warehouseLocations>;
  boxes: {
    id: string;
    legacyArgosId: number | null;
    kind: BoxKind;
    partNumber: string | null;
    wipStep: { code: string | null; seq: number | null } | null;
    rack: string;
    side: string;
    position: number | null;
    pieces: number | null;
    addedOn: string | null;
    shopOrder: string | null;
    shopOrderDate: string | null;
    /** BR-47: FG load the box holds (set when the load entered the warehouse); null = no link. */
    loadCode: string | null;
    missingFields: string[];
    misplaced: string | null;
    updatedAt: string;
  }[];
};

/**
 * GET /api/integracion/almacen/v1 (agreed with Argos 2026-12-11). Unknown fields are null, never
 * 0 or invented text; only active boxes; `totals` is redundant with `boxes` on purpose so the
 * reader can check it.
 */
export async function warehouseContractV1(db: Db, now: Date): Promise<WarehouseContractV1> {
  const boxes = await listWarehouseBoxes(db);
  return {
    version: 1,
    source: "ATLAS",
    generatedAt: now.toISOString(),
    totals: {
      boxes: boxes.length,
      wip: boxes.filter((b) => b.kind === "WIP").length,
      fg: boxes.filter((b) => b.kind === "FG").length,
      pieces: boxes.reduce((s, b) => s + (b.pieces ?? 0), 0),
      misplaced: boxes.filter((b) => b.misplaced).length,
      incomplete: boxes.filter((b) => b.missingFields.length > 0).length,
    },
    locations: warehouseLocations(),
    boxes: boxes.map((b) => ({
      id: b.id,
      legacyArgosId: b.legacyArgosId,
      kind: b.kind,
      partNumber: b.partNumber,
      wipStep:
        b.wipStepCode === null && b.wipStepSeq === null
          ? null
          : { code: b.wipStepCode, seq: b.wipStepSeq },
      rack: b.rack,
      side: b.side,
      position: b.position,
      pieces: b.pieces,
      addedOn: b.addedOn,
      shopOrder: b.shopOrder,
      shopOrderDate: b.shopOrderDate,
      loadCode: b.loadCode,
      missingFields: b.missingFields,
      misplaced: b.misplaced,
      updatedAt: b.updatedAt ?? b.createdAt,
    })),
  };
}
