import { z } from "zod";
import { DomainError } from "@/domain/errors";
import { parseScannedCode } from "@/domain/ids";
import type { Actor } from "@/domain/load/snapshot";
import { assertCan } from "@/domain/permissions";
import { plantDateOf, plantTimeZone } from "@/domain/shifts";
import {
  SHIPPING_DOCKS,
  contentBySoPn,
  currentDockShipment,
  shipmentReadiness,
  plantDayBounds,
  rescheduleLate,
  windowPhase,
  type WindowPhase,
} from "@/domain/shipping";
import type { PrismaClient } from "@/generated/prisma/client";
import { getShiftHistory } from "@/infrastructure/config/shift-schedule";
import { withIdempotency } from "@/infrastructure/db/idempotency";
import type { Tx } from "@/infrastructure/db/types";
import { TX_OPTIONS, makeCtx, type Deps } from "./deps";
import { completeShipStep } from "./ship-step";

/**
 * BR-52: the dock. Each dock (andén) has a TV with the checklist of the shipment it is loading:
 * the loads planned for that truck, ticked off as they are scanned onto it.
 */

function dockNumber(raw: unknown): number {
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > SHIPPING_DOCKS) {
    throw new DomainError("INVALID_INPUT", `El andén debe ser del 1 al ${SHIPPING_DOCKS}.`);
  }
  return n;
}

/**
 * A dock's open shipments of any date (late, today's and future: the dock works on the nearest,
 * BR-52) plus the ones shipped today, with their items.
 */
async function dockShipments(db: PrismaClient | Tx, dock: number, now: Date) {
  const timeZone = plantTimeZone(await getShiftHistory(db));
  const day = plantDayBounds(now, timeZone);
  const rows = await db.shipment.findMany({
    where: {
      dock,
      windowStart: { not: null },
      OR: [
        { status: "DRAFT" },
        { status: "SHIPPED", windowStart: { gte: day.start, lt: day.end } },
      ],
    },
    orderBy: { windowStart: "asc" },
    include: {
      items: {
        orderBy: [
          { shopOrderSnapshot: "asc" },
          { partNumberSnapshot: "asc" },
          { loadCodeSnapshot: "asc" },
        ],
      },
    },
  });
  return {
    timeZone,
    today: day.date,
    rows: rows.map((r) => ({ ...r, windowStart: r.windowStart!, windowEnd: r.windowEnd! })),
  };
}

export type DockBoard = {
  dock: number;
  generatedAt: string;
  timeZone: string;
  current: {
    id: string;
    number: string;
    customer: string | null;
    windowStart: string;
    windowEnd: string;
    /** Plant date of the window; boards show it when it is not today. */
    date: string;
    isToday: boolean;
    phase: WindowPhase;
    /** BR-53: the agreed window when Atlas moved it for being late. */
    originalWindow: { start: string; end: string } | null;
    confirmationPrintedAt: string | null;
    readiness: ReturnType<typeof shipmentReadiness>;
    /** By SO + PN: boxes (one load = one box), pieces, boxes already on the truck. */
    content: ReturnType<typeof contentBySoPn>;
    items: {
      itemId: string;
      loadCode: string;
      partNumber: string;
      shopOrder: string;
      quantity: number;
      loadedAt: string | null;
    }[];
  } | null;
  shippedToday: number;
  /** Last shipment that left this dock today (the "embarque cerrado" state). */
  lastShipped: { number: string; customer: string | null; shippedAt: string | null } | null;
  /** BR-57: boxes refused at this dock in the last minute ("NO SUBIR AL CAMIÓN"). */
  wrongScans: { id: string; loadCode: string; shipmentNumber: string; at: string }[];
};

export async function getDockBoard(
  db: PrismaClient,
  rawDock: unknown,
  now: Date,
): Promise<DockBoard> {
  const dock = dockNumber(rawDock);
  const { timeZone, today, rows } = await dockShipments(db, dock, now);
  const current = currentDockShipment(rows);
  return {
    dock,
    generatedAt: now.toISOString(),
    timeZone,
    current: current && {
      id: current.id,
      number: current.number,
      customer: current.customer,
      windowStart: current.windowStart.toISOString(),
      windowEnd: current.windowEnd.toISOString(),
      date: plantDateOf(current.windowStart, timeZone),
      isToday: plantDateOf(current.windowStart, timeZone) === today,
      phase: windowPhase(now, current.windowStart, current.windowEnd),
      originalWindow:
        current.originalWindowStart && current.originalWindowEnd
          ? {
              start: current.originalWindowStart.toISOString(),
              end: current.originalWindowEnd.toISOString(),
            }
          : null,
      confirmationPrintedAt: current.confirmationPrintedAt?.toISOString() ?? null,
      readiness: shipmentReadiness(current.items, current.confirmationPrintedAt),
      content: contentBySoPn(
        current.items.map((i) => ({
          shopOrder: i.shopOrderSnapshot,
          partNumber: i.partNumberSnapshot,
          quantity: i.quantity,
          loadedAt: i.loadedAt,
        })),
      ),
      items: current.items.map((i) => ({
        itemId: i.id,
        loadCode: i.loadCodeSnapshot,
        partNumber: i.partNumberSnapshot,
        shopOrder: i.shopOrderSnapshot,
        quantity: i.quantity,
        loadedAt: i.loadedAt?.toISOString() ?? null,
      })),
    },
    shippedToday: rows.filter((r) => r.status === "SHIPPED").length,
    lastShipped: (() => {
      const last = rows
        .filter((r) => r.status === "SHIPPED")
        .sort((a, b) => (b.shippedAt?.getTime() ?? 0) - (a.shippedAt?.getTime() ?? 0))[0];
      return last
        ? {
            number: last.number,
            customer: last.customer,
            shippedAt: last.shippedAt?.toISOString() ?? null,
          }
        : null;
    })(),
    wrongScans: (
      await db.auditLog.findMany({
        where: {
          action: "DOCK_WRONG_TRUCK",
          createdAt: { gte: new Date(now.getTime() - 60_000) },
        },
        orderBy: { id: "desc" },
        take: 10,
        select: { id: true, createdAt: true, metadata: true },
      })
    )
      .map((a) => ({
        a,
        m: (a.metadata ?? {}) as { dock?: unknown; loadCode?: unknown; shipmentNumber?: unknown },
      }))
      .filter(({ m }) => Number(m.dock) === dock)
      .map(({ a, m }) => ({
        id: String(a.id),
        loadCode: String(m.loadCode ?? ""),
        shipmentNumber: String(m.shipmentNumber ?? ""),
        at: a.createdAt.toISOString(),
      })),
  };
}

export const loadAtDockSchema = z.object({
  clientActionId: z.uuid(),
  dock: z.number().int(),
  loadCode: z.string().trim().min(1).max(60),
});

/**
 * Scans a load onto the truck at a dock: ticks it off in the dock's current shipment. A load
 * that is not planned for that truck is refused (it must not go). Scanning it again is a no-op.
 */
/**
 * BR-57: a box scanned onto the wrong truck is refused (and nothing changes); the attempt is
 * recorded apart so administration sees it in the news.
 */
export async function loadAtDockUseCase(deps: Deps, actor: Actor, raw: unknown) {
  try {
    return await loadAtDock(deps, actor, raw);
  } catch (e) {
    const display =
      e instanceof DomainError
        ? (e.details?.display as
            { kind?: string; loadCode?: string; shipmentNumber?: string } | undefined)
        : undefined;
    if (display?.kind === "WRONG_TRUCK") {
      await deps.db.auditLog
        .create({
          data: {
            actorId: actor.userId,
            action: "DOCK_WRONG_TRUCK",
            entityType: "shipment",
            entityId: display.shipmentNumber ?? "—",
            metadata: {
              loadCode: display.loadCode ?? null,
              shipmentNumber: display.shipmentNumber ?? null,
              dock: (raw as { dock?: unknown })?.dock ?? null,
            },
          },
        })
        .catch(() => undefined);
    }
    throw e;
  }
}

async function loadAtDock(deps: Deps, actor: Actor, raw: unknown) {
  assertCan(actor.role, "shipment.load");
  const parsed = loadAtDockSchema.safeParse(raw);
  if (!parsed.success) {
    throw new DomainError("INVALID_INPUT", "Escanea el ticket de la carga y elige el andén.");
  }
  const req = parsed.data;
  const dock = dockNumber(req.dock);
  const code = parseScannedCode(req.loadCode);
  if (!code) throw new DomainError("INVALID_INPUT", "El código escaneado no es de una carga.");
  const ctx = makeCtx(deps);
  const { result } = await deps.db.$transaction(
    (tx) =>
      withIdempotency(
        tx,
        {
          clientActionId: req.clientActionId,
          userId: actor.userId,
          actionType: "LOAD_AT_DOCK",
          request: req,
        },
        async () => {
          const { rows } = await dockShipments(tx, dock, ctx.now);
          const current = currentDockShipment(rows);
          if (!current) {
            throw new DomainError(
              "INVALID_STATE",
              `El andén ${dock} no tiene embarques programados.`,
            );
          }
          // Serialize scans of the same shipment (and refuse one confirmed meanwhile).
          const [locked] = await tx.$queryRaw<{ status: string }[]>`
            SELECT status::text AS status FROM shipment WHERE id = ${current.id}::uuid FOR UPDATE`;
          if (locked?.status !== "DRAFT") {
            throw new DomainError("STALE_STATE", "El embarque cambió. Escanea de nuevo.");
          }
          const item = await tx.shipmentItem.findFirst({
            where: { shipmentId: current.id, loadCodeSnapshot: code },
          });
          if (!item) {
            throw new DomainError(
              "INVALID_STATE",
              `La carga ${code} NO va en este camión (${current.number}). No la subas.`,
              { display: { kind: "WRONG_TRUCK", loadCode: code, shipmentNumber: current.number } },
            );
          }
          const total = current.items.length;
          if (item.loadedAt) {
            const done = current.items.filter((i) => i.loadedAt).length;
            return {
              shipmentId: current.id,
              shipmentNumber: current.number,
              loadCode: code,
              already: true,
              done,
              total,
            };
          }
          await tx.shipmentItem.update({
            where: { id: item.id },
            data: { loadedAt: ctx.now, loadedById: actor.userId },
          });
          // BR-54: on the truck = its SHIP (FINISH) step is done.
          await completeShipStep(tx, actor, ctx, {
            loadCode: code,
            shipmentNumber: current.number,
            dock,
            clientActionId: req.clientActionId,
          });
          await tx.auditLog.create({
            data: {
              actorId: actor.userId,
              action: "SHIPMENT_ITEM_LOADED",
              entityType: "shipment",
              entityId: current.id,
              metadata: { number: current.number, dock, loadCode: code },
              clientActionId: req.clientActionId,
              createdAt: ctx.now,
            },
          });
          const done = current.items.filter((i) => i.loadedAt).length + 1;
          return {
            shipmentId: current.id,
            shipmentNumber: current.number,
            loadCode: code,
            already: false,
            done,
            total,
          };
        },
      ),
    TX_OPTIONS,
  );
  return result;
}

export const confirmationPrintSchema = z.object({
  clientActionId: z.uuid(),
  shipmentId: z.uuid(),
});

/**
 * BR-52: records that the confirmation sheet was printed (the screen prints it, then calls
 * this). Only once every planned load is on the truck. Every print is audited; the last one is
 * kept on the shipment and unlocks "embarcado".
 */
export async function recordConfirmationPrintUseCase(deps: Deps, actor: Actor, raw: unknown) {
  assertCan(actor.role, "shipment.load");
  const parsed = confirmationPrintSchema.safeParse(raw);
  if (!parsed.success) throw new DomainError("INVALID_INPUT", "Embarque inválido.");
  const req = parsed.data;
  const ctx = makeCtx(deps);
  const { result } = await deps.db.$transaction(
    (tx) =>
      withIdempotency(
        tx,
        {
          clientActionId: req.clientActionId,
          userId: actor.userId,
          actionType: "PRINT_SHIPMENT_CONFIRMATION",
          request: req,
        },
        async () => {
          const [s] = await tx.$queryRaw<{ number: string; status: string }[]>`
            SELECT number, status::text AS status FROM shipment
            WHERE id = ${req.shipmentId}::uuid FOR UPDATE`;
          if (!s) throw new DomainError("NOT_FOUND", "No existe el embarque.");
          if (s.status !== "DRAFT") {
            throw new DomainError("INVALID_STATE", `El embarque ${s.number} ya no está abierto.`);
          }
          const items = await tx.shipmentItem.findMany({
            where: { shipmentId: req.shipmentId },
            select: { loadedAt: true },
          });
          const ready = shipmentReadiness(items, null);
          if (!ready.canPrint) {
            throw new DomainError(
              "INVALID_STATE",
              `Todavía no se puede imprimir la confirmación de ${s.number}. ${ready.blocker}`,
            );
          }
          await tx.shipment.update({
            where: { id: req.shipmentId },
            data: { confirmationPrintedAt: ctx.now, confirmationPrintedById: actor.userId },
          });
          await tx.auditLog.create({
            data: {
              actorId: actor.userId,
              action: "SHIPMENT_CONFIRMATION_PRINTED",
              entityType: "shipment",
              entityId: req.shipmentId,
              metadata: { number: s.number, loads: items.length },
              clientActionId: req.clientActionId,
              createdAt: ctx.now,
            },
          });
          return { printedAt: ctx.now.toISOString() };
        },
      ),
    TX_OPTIONS,
  );
  return result;
}

/**
 * BR-53: moves the late shipments of every dock (see `rescheduleLate`). Runs every minute on the
 * server (src/instrumentation.ts). Keeps the agreed window in `original_window_*` the first time
 * and audits every move as the system (no actor).
 */
export async function rescheduleLateShipments(deps: Deps) {
  const ctx = makeCtx(deps);
  const timeZone = plantTimeZone(await getShiftHistory(deps.db));
  const day = plantDayBounds(ctx.now, timeZone);
  const moved: { number: string; dock: number; windowStart: Date; windowEnd: Date }[] = [];
  for (let dock = 1; dock <= SHIPPING_DOCKS; dock++) {
    await deps.db.$transaction(async (tx) => {
      const ids = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM shipment
        WHERE dock = ${dock} AND status = 'DRAFT' AND window_start IS NOT NULL
        ORDER BY window_start FOR UPDATE`;
      if (!ids.length) return;
      const rows = await tx.shipment.findMany({
        where: { id: { in: ids.map((r) => r.id) } },
        include: { items: { select: { loadedAt: true } } },
      });
      const moves = rescheduleLate(
        ctx.now,
        day.end,
        rows.map((r) => ({
          id: r.id,
          windowStart: r.windowStart!,
          windowEnd: r.windowEnd!,
          loading: r.items.some((i) => i.loadedAt !== null),
        })),
      );
      for (const m of moves) {
        const r = rows.find((x) => x.id === m.id)!;
        await tx.shipment.update({
          where: { id: r.id },
          data: {
            windowStart: m.windowStart,
            windowEnd: m.windowEnd,
            originalWindowStart: r.originalWindowStart ?? r.windowStart,
            originalWindowEnd: r.originalWindowEnd ?? r.windowEnd,
          },
        });
        await tx.auditLog.create({
          data: {
            actorId: null,
            action: "SHIPMENT_RESCHEDULED",
            entityType: "shipment",
            entityId: r.id,
            metadata: {
              number: r.number,
              dock,
              reason: "late",
              from: { start: r.windowStart!.toISOString(), end: r.windowEnd!.toISOString() },
              to: { start: m.windowStart.toISOString(), end: m.windowEnd.toISOString() },
            },
            createdAt: ctx.now,
          },
        });
        moved.push({ number: r.number, dock, ...m });
      }
    }, TX_OPTIONS);
  }
  return moved;
}
