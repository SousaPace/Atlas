import { SHIP_PROCESS_CODE } from "@/domain/load/snapshot";
import { plantDateOf, plantTimeZone } from "@/domain/shifts";
import {
  SHIPPING_DOCKS,
  currentDockShipment,
  plantDayBounds,
  shipmentReadiness,
  windowPhase,
  type WindowPhase,
} from "@/domain/shipping";
import type { PrismaClient } from "@/generated/prisma/client";
import { getShiftHistory } from "@/infrastructure/config/shift-schedule";
import { isLoadComplete, summarizeDay, type DaySummary } from "./warehouse-day";
import { getWarehouseBoard } from "./warehouse-board";

/**
 * Read model of the warehouse TV display (BR-56, 2026-12-16): what the forklift drivers need to
 * see from the warehouse entrance. Read-only; no second source of truth — every figure comes from
 * the shipments, their scanned items (BR-52), the loads and the warehouse boxes.
 *
 * One load = one ticket = one box (BR-47, BR-52): a shipment's boxes are its items.
 */

export type DisplayBox = {
  loadCode: string;
  partNumber: string;
  shopOrder: string;
  quantity: number;
  /** Real dock-scan confirmation (BR-52); null = still to load. */
  loadedAt: string | null;
  /** A real condition that blocks loading it (the load is on HOLD or in the trash). */
  incident: string | null;
};

export type DisplayShipment = {
  id: string;
  number: string;
  customer: string | null;
  dock: number;
  windowStart: string;
  windowEnd: string;
  /** Plant date of the window; shown when it is not today. */
  date: string;
  isToday: boolean;
  phase: WindowPhase;
  /** BR-53: the agreed window when Atlas moved it for being late. */
  originalWindow: { start: string; end: string } | null;
  printed: boolean;
  total: number;
  loaded: number;
  pieces: number;
  /**
   * Every planned box scanned onto the truck (server-side, BR-52). The TV takes the shipment off
   * its active table then (presentation only); the dock stays taken until it is SHIPPED.
   */
  loadComplete: boolean;
  /** Every box, pending first (by load code), loaded after (by scan time). */
  boxes: DisplayBox[];
  /** Later shipments of the same dock (their boxes are NOT mixed in). */
  next: {
    number: string;
    customer: string | null;
    windowStart: string;
    date: string;
    boxes: number;
  }[];
};

export type DockState = "AVAILABLE" | "UPCOMING" | "OPEN" | "LATE" | "LOADING" | "READY";

export type DockStatus = {
  dock: number;
  state: DockState;
  customer: string | null;
  shipmentNumber: string | null;
  shippedToday: number;
};

export type IncomingLoad = {
  loadCode: string;
  partNumber: string;
  /** Loads always enter the warehouse as FG (BR-47); WIP boxes are captured apart. */
  destination: "FG";
  /** One load = one box. */
  boxes: 1;
  pieces: number;
  /** READY = route finished, waiting for its warehouse entry; LAST_STEP = still at its last process. */
  stage: "READY" | "LAST_STEP";
};

export type WipPanel = {
  boxes: number;
  pieces: number;
  boxesWithoutPieces: number;
  byPartNumber: { partNumber: string; boxes: number }[];
};

export type WarehouseDisplay = {
  generatedAt: string;
  timeZone: string;
  plantDate: string;
  docks: DockStatus[];
  /** Shipments the docks are working on, by dock (one per dock at most). */
  shipments: DisplayShipment[];
  /** Drafts without dock/window: they cannot be placed on a dock. */
  unscheduledDrafts: number;
  incoming: {
    ready: number;
    atLastStep: number;
    loads: IncomingLoad[];
    byPartNumber: { partNumber: string; boxes: number }[];
  };
  wip: { finishing: WipPanel; machining: WipPanel };
  /** How the plant day's shipments are going (warehouse-day.ts has the definitions). */
  day: DaySummary;
};

function dockState(s: DisplayShipment): DockState {
  if (s.loadComplete) return "READY";
  if (s.loaded > 0) return "LOADING";
  return s.phase;
}

export async function getWarehouseDisplay(db: PrismaClient, now: Date): Promise<WarehouseDisplay> {
  const timeZone = plantTimeZone(await getShiftHistory(db));
  const day = plantDayBounds(now, timeZone);

  const [rows, board, readyLoads, lastStepIds] = await Promise.all([
    // Same set the dock TVs use (BR-52): open drafts of any date + the ones shipped today.
    db.shipment.findMany({
      where: {
        dock: { not: null },
        windowStart: { not: null },
        OR: [
          { status: "DRAFT" },
          { status: "SHIPPED", windowStart: { gte: day.start, lt: day.end } },
        ],
      },
      orderBy: { windowStart: "asc" },
      include: { items: { orderBy: { loadCodeSnapshot: "asc" } } },
    }),
    getWarehouseBoard(db, now),
    db.load.findMany({
      where: { trashedAt: null, inventoryState: "PRE_WAREHOUSE" },
      orderBy: { updatedAt: "asc" },
      select: { code: true, quantity: true, product: { select: { partNumber: true } } },
    }),
    // At their last production step (only SHIP, done at the dock, may follow — BR-54).
    db.$queryRaw<{ id: string }[]>`
      SELECT l.id FROM load l
        JOIN load_route_step c ON c.id = l.current_step_id
       WHERE l.trashed_at IS NULL AND l.inventory_state = 'PRODUCTION'
         AND l.workflow_state IN ('IN_PROCESS', 'WAITING') AND l.quantity > 0
         AND NOT EXISTS (
           SELECT 1 FROM load_route_step n
            WHERE n.load_id = l.id AND n.position > c.position AND n.status = 'PENDING'
              AND n.process_code_snapshot <> ${SHIP_PROCESS_CODE})`,
  ]);
  const lastStepLoads = await db.load.findMany({
    where: { id: { in: lastStepIds.map((r) => r.id) } },
    orderBy: { updatedAt: "asc" },
    select: { code: true, quantity: true, product: { select: { partNumber: true } } },
  });

  // Real incidents of the loads on the shipments: HOLD or trash.
  const codes = [...new Set(rows.flatMap((r) => r.items.map((i) => i.loadCodeSnapshot)))];
  const loads = await db.load.findMany({
    where: { code: { in: codes } },
    select: {
      code: true,
      trashedAt: true,
      holds: { where: { releasedAt: null }, select: { reason: true }, take: 1 },
    },
  });
  const incidentOf = new Map(
    loads.map((l) => [
      l.code,
      l.trashedAt ? "En el basurero" : l.holds[0] ? `Retenida: ${l.holds[0].reason}` : null,
    ]),
  );

  const docks: DockStatus[] = [];
  const shipments: DisplayShipment[] = [];
  for (let dock = 1; dock <= SHIPPING_DOCKS; dock++) {
    const mine = rows
      .filter((r) => r.dock === dock)
      .map((r) => ({ ...r, windowStart: r.windowStart!, windowEnd: r.windowEnd! }));
    const current = currentDockShipment(mine);
    const shippedToday = mine.filter((r) => r.status === "SHIPPED").length;
    if (!current) {
      docks.push({ dock, state: "AVAILABLE", customer: null, shipmentNumber: null, shippedToday });
      continue;
    }
    const boxes: DisplayBox[] = current.items.map((i) => ({
      loadCode: i.loadCodeSnapshot,
      partNumber: i.partNumberSnapshot,
      shopOrder: i.shopOrderSnapshot,
      quantity: i.quantity,
      loadedAt: i.loadedAt?.toISOString() ?? null,
      incident: i.loadedAt ? null : (incidentOf.get(i.loadCodeSnapshot) ?? null),
    }));
    boxes.sort((a, b) =>
      !a.loadedAt !== !b.loadedAt
        ? a.loadedAt
          ? 1
          : -1
        : a.loadedAt && b.loadedAt
          ? a.loadedAt.localeCompare(b.loadedAt) || a.loadCode.localeCompare(b.loadCode)
          : a.loadCode.localeCompare(b.loadCode),
    );
    const ready = shipmentReadiness(current.items, current.confirmationPrintedAt);
    const s: DisplayShipment = {
      id: current.id,
      number: current.number,
      customer: current.customer,
      dock,
      windowStart: current.windowStart.toISOString(),
      windowEnd: current.windowEnd.toISOString(),
      date: plantDateOf(current.windowStart, timeZone),
      isToday: plantDateOf(current.windowStart, timeZone) === day.date,
      phase: windowPhase(now, current.windowStart, current.windowEnd),
      originalWindow:
        current.originalWindowStart && current.originalWindowEnd
          ? {
              start: current.originalWindowStart.toISOString(),
              end: current.originalWindowEnd.toISOString(),
            }
          : null,
      printed: current.confirmationPrintedAt !== null,
      total: ready.total,
      loaded: ready.loaded,
      pieces: current.items.reduce((a, i) => a + i.quantity, 0),
      loadComplete: isLoadComplete(current.items),
      boxes,
      next: mine
        .filter(
          (r) => r.status === "DRAFT" && r.id !== current.id && r.windowStart > current.windowStart,
        )
        .map((r) => ({
          number: r.number,
          customer: r.customer,
          windowStart: r.windowStart.toISOString(),
          date: plantDateOf(r.windowStart, timeZone),
          boxes: r.items.length,
        })),
    };
    shipments.push(s);
    docks.push({
      dock,
      state: dockState(s),
      customer: s.customer,
      shipmentNumber: s.number,
      shippedToday,
    });
  }

  const incomingLoads: IncomingLoad[] = [
    ...readyLoads.map((l) => ({ l, stage: "READY" as const })),
    ...lastStepLoads.map((l) => ({ l, stage: "LAST_STEP" as const })),
  ].map(({ l, stage }) => ({
    loadCode: l.code,
    partNumber: l.product.partNumber,
    destination: "FG",
    boxes: 1,
    pieces: l.quantity,
    stage,
  }));
  const byPn = new Map<string, number>();
  for (const l of incomingLoads) byPn.set(l.partNumber, (byPn.get(l.partNumber) ?? 0) + 1);

  const panel = (g: (typeof board.wip)["ACABADO"]): WipPanel => ({
    boxes: g.boxes,
    pieces: g.pieces,
    boxesWithoutPieces: g.boxesWithoutPieces,
    byPartNumber: g.byPartNumber.map(({ partNumber, boxes }) => ({ partNumber, boxes })),
  });

  return {
    generatedAt: now.toISOString(),
    timeZone,
    plantDate: day.date,
    docks,
    shipments,
    unscheduledDrafts: board.unscheduledDrafts,
    incoming: {
      ready: readyLoads.length,
      atLastStep: lastStepLoads.length,
      loads: incomingLoads,
      byPartNumber: [...byPn]
        .map(([partNumber, boxes]) => ({ partNumber, boxes }))
        .sort((a, b) => b.boxes - a.boxes || a.partNumber.localeCompare(b.partNumber)),
    },
    wip: { finishing: panel(board.wip.ACABADO), machining: panel(board.wip.MAQUINADO) },
    day: summarizeDay(
      rows.map((r) => ({ status: r.status, windowStart: r.windowStart!, items: r.items })),
      day,
    ),
  };
}
