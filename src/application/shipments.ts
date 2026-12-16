import { z } from "zod";
import { DomainError } from "@/domain/errors";
import { parseScannedCode } from "@/domain/ids";
import type { Actor } from "@/domain/load/snapshot";
import { assertCan } from "@/domain/permissions";
import { plantTimeZone } from "@/domain/shifts";
import { buildSchedule, shipmentReadiness } from "@/domain/shipping";
import { Prisma } from "@/generated/prisma/client";
import { withIdempotency } from "@/infrastructure/db/idempotency";
import { priceAt } from "@/infrastructure/db/prices";
import type { Tx } from "@/infrastructure/db/types";
import { getShiftHistory } from "@/infrastructure/config/shift-schedule";
import { TX_OPTIONS, makeCtx, type Deps } from "./deps";
import { runLoadCommandInTx } from "./load-commands";
import { removeBoxesOfEmptiedLoad } from "./warehouse-entry";
import { reopenShipStep } from "./ship-step";

/**
 * Shipments (BR-13, BR-24). WAREHOUSE builds a DRAFT, adds loads (partial quantities allowed),
 * and confirms it. Confirming is final (FOB): quantities leave the loads, prices are frozen.
 */

function parse<T>(schema: z.ZodType<T>, raw: unknown): T {
  const r = schema.safeParse(raw);
  if (!r.success) {
    throw new DomainError("INVALID_INPUT", "Datos incompletos o inválidos. Revisa la captura.", {
      issues: r.error.issues,
    });
  }
  return r.data;
}

async function lockDraft(tx: Tx, shipmentId: string) {
  const rows = await tx.$queryRaw<{ id: string; number: string; status: string }[]>`
    SELECT id, number, status::text AS status FROM shipment WHERE id = ${shipmentId}::uuid FOR UPDATE`;
  const s = rows[0];
  if (!s) throw new DomainError("NOT_FOUND", "No existe el embarque.");
  if (s.status !== "DRAFT") {
    throw new DomainError(
      "INVALID_STATE",
      `El embarque ${s.number} ya está ${s.status === "SHIPPED" ? "cerrado (salió de planta)" : "cancelado"}; no se puede modificar.`,
    );
  }
  return s;
}

/** BR-52: the printed confirmation no longer matches once the planned loads change. */
async function voidConfirmationPrint(tx: Tx, shipmentId: string) {
  await tx.shipment.update({
    where: { id: shipmentId },
    data: { confirmationPrintedAt: null, confirmationPrintedById: null },
  });
}

async function audit(
  tx: Tx,
  actor: Actor,
  action: string,
  entityId: string,
  clientActionId: string,
  now: Date,
  metadata: object,
) {
  await tx.auditLog.create({
    data: {
      actorId: actor.userId,
      action,
      entityType: "shipment",
      entityId,
      metadata: JSON.parse(JSON.stringify(metadata)),
      clientActionId,
      createdAt: now,
    },
  });
}

export const createShipmentSchema = z.object({
  clientActionId: z.uuid(),
  customer: z.string().trim().max(120).nullish(),
});

export async function createShipmentUseCase(deps: Deps, actor: Actor, raw: unknown) {
  assertCan(actor.role, "shipment.manage");
  const req = parse(createShipmentSchema, raw);
  const ctx = makeCtx(deps);
  const { result } = await deps.db.$transaction(
    (tx) =>
      withIdempotency(
        tx,
        {
          clientActionId: req.clientActionId,
          userId: actor.userId,
          actionType: "CREATE_SHIPMENT",
          request: req,
        },
        async () => {
          const [{ seq }] = await tx.$queryRaw<
            { seq: bigint }[]
          >`SELECT nextval('shipment_number_seq') AS seq`;
          const number = `SHP-${String(seq).padStart(6, "0")}`;
          const s = await tx.shipment.create({
            data: {
              number,
              customer: req.customer?.trim() || null,
              createdById: actor.userId,
              createdAt: ctx.now,
            },
          });
          await audit(tx, actor, "SHIPMENT_CREATED", s.id, req.clientActionId, ctx.now, {
            number,
            customer: s.customer,
          });
          return { shipmentId: s.id, number };
        },
      ),
    TX_OPTIONS,
  );
  return result;
}

export const scheduleShipmentSchema = z.object({
  clientActionId: z.uuid(),
  shipmentId: z.uuid(),
  /** Absent = leave as is; "" or null = none. */
  customer: z.string().trim().max(120).nullish(),
  /** null = take it off the schedule. */
  schedule: z
    .object({
      dock: z.number().int(),
      date: z.string().trim(),
      start: z.string().trim(),
      end: z.string().trim(),
    })
    .nullable(),
});

/**
 * BR-50: puts a draft at a dock with its attention window (plant date + HH:MM–HH:MM), or takes
 * it off the schedule. Only drafts: a shipped or cancelled one keeps what it had.
 */
export async function scheduleShipmentUseCase(deps: Deps, actor: Actor, raw: unknown) {
  assertCan(actor.role, "shipment.manage");
  const req = parse(scheduleShipmentSchema, raw);
  const ctx = makeCtx(deps);
  const timeZone = plantTimeZone(await getShiftHistory(deps.db));
  const sched = req.schedule ? buildSchedule(req.schedule, timeZone) : null;
  const { result } = await deps.db.$transaction(
    (tx) =>
      withIdempotency(
        tx,
        {
          clientActionId: req.clientActionId,
          userId: actor.userId,
          actionType: "SCHEDULE_SHIPMENT",
          request: req,
        },
        async () => {
          const s = await lockDraft(tx, req.shipmentId);
          await tx.shipment.update({
            where: { id: s.id },
            data: {
              dock: sched?.dock ?? null,
              windowStart: sched?.windowStart ?? null,
              windowEnd: sched?.windowEnd ?? null,
              // BR-53: a manual schedule is the new agreement (e.g. arranged with the customer)
              originalWindowStart: null,
              originalWindowEnd: null,
              ...(req.customer !== undefined ? { customer: req.customer?.trim() || null } : {}),
            },
          });
          await audit(tx, actor, "SHIPMENT_SCHEDULED", s.id, req.clientActionId, ctx.now, {
            number: s.number,
            customer: req.customer,
            dock: sched?.dock ?? null,
            windowStart: sched?.windowStart.toISOString() ?? null,
            windowEnd: sched?.windowEnd.toISOString() ?? null,
          });
          return { shipmentId: s.id };
        },
      ),
    TX_OPTIONS,
  );
  return result;
}

export const addItemSchema = z.object({
  clientActionId: z.uuid(),
  shipmentId: z.uuid(),
  loadCode: z.string().trim().min(1).max(60),
  quantity: z.number().int().min(1).max(1_000_000),
});

/** Adds a load to a draft. Rejects quantities already reserved in other drafts. */
export async function addShipmentItemUseCase(deps: Deps, actor: Actor, raw: unknown) {
  assertCan(actor.role, "shipment.manage");
  const req = parse(addItemSchema, raw);
  const code = parseScannedCode(req.loadCode);
  if (!code)
    throw new DomainError("INVALID_INPUT", `"${req.loadCode}" no es un código de carga válido.`);
  const ctx = makeCtx(deps);
  const { result } = await deps.db.$transaction(
    (tx) =>
      withIdempotency(
        tx,
        {
          clientActionId: req.clientActionId,
          userId: actor.userId,
          actionType: "ADD_SHIPMENT_ITEM",
          request: { ...req, code },
        },
        async () => {
          const shipment = await lockDraft(tx, req.shipmentId);
          const rows = await tx.$queryRaw<
            { id: string }[]
          >`SELECT id FROM load WHERE code = ${code} FOR UPDATE`;
          if (!rows[0]) throw new DomainError("NOT_FOUND", `No existe la carga ${code}.`);
          const load = await tx.load.findUniqueOrThrow({
            where: { id: rows[0].id },
            include: { product: true, shopOrder: true, holds: { where: { releasedAt: null } } },
          });
          if (load.inventoryState !== "WAREHOUSE") {
            throw new DomainError("INVALID_STATE", `La carga ${code} no está en almacén.`);
          }
          if (load.holds.length)
            throw new DomainError(
              "LOAD_ON_HOLD",
              `La carga ${code} está en HOLD: ${load.holds[0].reason}.`,
            );
          const reserved = await tx.shipmentItem.aggregate({
            where: {
              loadId: load.id,
              shipment: { status: "DRAFT" },
              shipmentId: { not: shipment.id },
            },
            _sum: { quantity: true },
          });
          const available = load.quantity - (reserved._sum.quantity ?? 0);
          if (req.quantity > available) {
            throw new DomainError(
              "INVALID_INPUT",
              `Solo hay ${available} piezas disponibles de ${code} (${load.quantity} en almacén, ${reserved._sum.quantity ?? 0} apartadas en otros embarques).`,
            );
          }
          const item = await tx.shipmentItem.upsert({
            where: { shipmentId_loadId: { shipmentId: shipment.id, loadId: load.id } },
            update: { quantity: req.quantity, addedById: actor.userId, addedAt: ctx.now },
            create: {
              shipmentId: shipment.id,
              loadId: load.id,
              quantity: req.quantity,
              loadCodeSnapshot: load.code,
              partNumberSnapshot: load.product.partNumber,
              shopOrderSnapshot: load.shopOrder.number,
              addedById: actor.userId,
              addedAt: ctx.now,
            },
          });
          await voidConfirmationPrint(tx, shipment.id);
          await audit(tx, actor, "SHIPMENT_ITEM_SET", shipment.id, req.clientActionId, ctx.now, {
            number: shipment.number,
            loadCode: code,
            quantity: req.quantity,
          });
          return { itemId: item.id };
        },
      ),
    TX_OPTIONS,
  );
  return result;
}

export const removeItemSchema = z.object({
  clientActionId: z.uuid(),
  shipmentId: z.uuid(),
  itemId: z.uuid(),
});

export async function removeShipmentItemUseCase(deps: Deps, actor: Actor, raw: unknown) {
  assertCan(actor.role, "shipment.manage");
  const req = parse(removeItemSchema, raw);
  const ctx = makeCtx(deps);
  await deps.db.$transaction(
    (tx) =>
      withIdempotency(
        tx,
        {
          clientActionId: req.clientActionId,
          userId: actor.userId,
          actionType: "REMOVE_SHIPMENT_ITEM",
          request: req,
        },
        async () => {
          const shipment = await lockDraft(tx, req.shipmentId);
          const item = await tx.shipmentItem.findFirst({
            where: { id: req.itemId, shipmentId: shipment.id },
          });
          if (!item) throw new DomainError("NOT_FOUND", "Esa partida ya no está en el embarque.");
          await tx.shipmentItem.delete({ where: { id: item.id } });
          if (item.loadedAt) {
            await reopenShipStep(tx, actor, ctx, {
              loadCode: item.loadCodeSnapshot,
              shipmentNumber: shipment.number,
              reason: `Se quitó del embarque ${shipment.number}`,
              clientActionId: req.clientActionId,
            });
          }
          await voidConfirmationPrint(tx, req.shipmentId);
          await audit(
            tx,
            actor,
            "SHIPMENT_ITEM_REMOVED",
            shipment.id,
            req.clientActionId,
            ctx.now,
            { number: shipment.number, loadCode: item.loadCodeSnapshot, quantity: item.quantity },
          );
          return { ok: true };
        },
      ),
    TX_OPTIONS,
  );
}

export const cancelShipmentSchema = z.object({ clientActionId: z.uuid(), shipmentId: z.uuid() });

export async function cancelShipmentUseCase(deps: Deps, actor: Actor, raw: unknown) {
  assertCan(actor.role, "shipment.manage");
  const req = parse(cancelShipmentSchema, raw);
  const ctx = makeCtx(deps);
  await deps.db.$transaction(
    (tx) =>
      withIdempotency(
        tx,
        {
          clientActionId: req.clientActionId,
          userId: actor.userId,
          actionType: "CANCEL_SHIPMENT",
          request: req,
        },
        async () => {
          const shipment = await lockDraft(tx, req.shipmentId);
          await tx.shipment.update({
            where: { id: shipment.id },
            data: { status: "CANCELLED", cancelledById: actor.userId, cancelledAt: ctx.now },
          });
          const loaded = await tx.shipmentItem.findMany({
            where: { shipmentId: shipment.id, loadedAt: { not: null } },
            select: { loadCodeSnapshot: true },
          });
          for (const it of loaded) {
            await reopenShipStep(tx, actor, ctx, {
              loadCode: it.loadCodeSnapshot,
              shipmentNumber: shipment.number,
              reason: `Embarque ${shipment.number} cancelado`,
              clientActionId: req.clientActionId,
            });
          }
          await audit(tx, actor, "SHIPMENT_CANCELLED", shipment.id, req.clientActionId, ctx.now, {
            number: shipment.number,
          });
          return { ok: true };
        },
      ),
    TX_OPTIONS,
  );
}

export const confirmShipmentSchema = z.object({
  clientActionId: z.uuid(),
  shipmentId: z.uuid(),
  /** What the operator saw and confirmed; any difference is a stale screen. */
  expectedItems: z.array(z.object({ itemId: z.uuid(), quantity: z.number().int().min(1) })).min(1),
});

/**
 * Final, FOB (BR-24): every item leaves its load (partial or full), prices are frozen on the
 * items (BR-13), and the shipment becomes immutable. All or nothing.
 */
export async function confirmShipmentUseCase(deps: Deps, actor: Actor, raw: unknown) {
  assertCan(actor.role, "shipment.ship");
  const req = parse(confirmShipmentSchema, raw);
  const ctx = makeCtx(deps);
  const { result, replayed } = await deps.db.$transaction(
    (tx) =>
      withIdempotency(
        tx,
        {
          clientActionId: req.clientActionId,
          userId: actor.userId,
          actionType: "CONFIRM_SHIPMENT",
          request: req,
        },
        async () => {
          const shipment = await lockDraft(tx, req.shipmentId);
          const items = await tx.shipmentItem.findMany({
            where: { shipmentId: shipment.id },
            include: { load: { select: { id: true, code: true, productId: true } } },
            orderBy: { loadCodeSnapshot: "asc" }, // fixed lock order
          });
          const seen = new Map(req.expectedItems.map((i) => [i.itemId, i.quantity]));
          if (items.length !== seen.size || items.some((i) => seen.get(i.id) !== i.quantity)) {
            throw new DomainError(
              "STALE_STATE",
              `El embarque ${shipment.number} cambió mientras lo revisabas. Actualiza y confirma de nuevo.`,
            );
          }
          // BR-52: every load scanned onto the truck at the dock, and the sheet printed after.
          const { confirmationPrintedAt } = await tx.shipment.findUniqueOrThrow({
            where: { id: shipment.id },
            select: { confirmationPrintedAt: true },
          });
          const ready = shipmentReadiness(items, confirmationPrintedAt);
          if (!ready.canShip) {
            throw new DomainError(
              "INVALID_STATE",
              `El embarque ${shipment.number} todavía no puede salir. ${ready.blocker}`,
            );
          }
          let total = new Prisma.Decimal(0);
          let itemsWithoutPrice = 0;
          for (const item of items) {
            await runLoadCommandInTx(tx, actor, ctx, {
              code: item.load.code,
              expectedVersion: null, // the confirmed item list is the freshness check
              command: {
                type: "SHIP_QUANTITY",
                shipmentId: shipment.id,
                shipmentNumber: shipment.number,
                quantity: item.quantity,
              },
              clientActionId: req.clientActionId,
            });
            // BR-47: a load that left completely takes its warehouse boxes with it.
            await removeBoxesOfEmptiedLoad(
              tx,
              actor,
              ctx.now,
              item.load.id,
              `Embarcada en ${shipment.number}`,
            );
            // BR-13/BR-36: the price in force at confirmation is frozen on the item.
            // No price configured → the snapshot stays NULL (unknown), never $0 (D9).
            const price = await priceAt(tx, item.load.productId, ctx.now);
            const value = price ? price.mul(item.quantity) : null;
            if (value) total = total.add(value);
            else itemsWithoutPrice += 1;
            await tx.shipmentItem.update({
              where: { id: item.id },
              data: { unitPriceSnapshot: price, valueSnapshot: value },
            });
          }
          await tx.shipment.update({
            where: { id: shipment.id },
            data: { status: "SHIPPED", shippedAt: ctx.now, shippedById: actor.userId },
          });
          await audit(tx, actor, "SHIPMENT_COMPLETED", shipment.id, req.clientActionId, ctx.now, {
            number: shipment.number,
            items: items.map((i) => ({ loadCode: i.loadCodeSnapshot, quantity: i.quantity })),
            totalValue: total.toString(),
            itemsWithoutPrice, // > 0 → totalValue is incomplete
          });
          return {
            number: shipment.number,
            items: items.length,
            totalValue: total.toString(),
            itemsWithoutPrice,
          };
        },
      ),
    TX_OPTIONS,
  );
  return { ...result, replayed };
}
