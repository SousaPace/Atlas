import { SHIP_PROCESS_CODE } from "@/domain/load/snapshot";
import { plantTimeZone } from "@/domain/shifts";
import {
  contentBySoPn,
  plantDayBounds,
  shipmentReadiness,
  windowPhase,
  type WindowPhase,
} from "@/domain/shipping";
import { wipReadiness, type RouteStepRef, type WipReadiness } from "@/domain/warehouse/readiness";
import type { PrismaClient } from "@/generated/prisma/client";
import { getShiftHistory } from "@/infrastructure/config/shift-schedule";

export type BoardShipment = {
  id: string;
  number: string;
  customer: string | null;
  dock: number;
  windowStart: string;
  windowEnd: string;
  phase: WindowPhase;
  /** BR-53: the agreed window when Atlas moved it for being late (null = never moved). */
  originalWindow: { start: string; end: string } | null;
  status: "DRAFT" | "SHIPPED";
  /** One load = one box (one printed ticket). */
  boxes: number;
  pieces: number;
  /** Boxes already scanned onto the truck at the dock (BR-52). */
  loaded: number;
  printed: boolean;
  /** What it carries, by SO + PN. */
  content: ReturnType<typeof contentBySoPn>;
};

export type ReadinessGroup = {
  boxes: number;
  pieces: number;
  /** Boxes captured without a piece count: their pieces are NOT in `pieces` (DATA GAP). */
  boxesWithoutPieces: number;
  /** By part number, most boxes first (warehouse TV display). */
  byPartNumber: { partNumber: string; boxes: number; pieces: number }[];
  /** Next processes, most boxes first. */
  byProcess: { code: string; name: string | null; boxes: number; pieces: number }[];
};

export type WarehouseBoard = {
  generatedAt: string;
  plantDate: string;
  timeZone: string;
  incoming: {
    /** Route finished, on their way to the warehouse (PRE_WAREHOUSE). */
    onTheWay: { loads: number; pieces: number };
    /** At the last production step of their route (only SHIP, done at the dock, may follow). */
    atLastStep: { loads: number; pieces: number };
  };
  shipments: BoardShipment[];
  /** Drafts with no dock/window: they cannot be shown in the day's list. */
  unscheduledDrafts: number;
  wip: Record<WipReadiness, ReadinessGroup>;
};

function emptyGroup(): ReadinessGroup {
  return { boxes: 0, pieces: 0, boxesWithoutPieces: 0, byPartNumber: [], byProcess: [] };
}

/**
 * Read model of the warehouse TV board (BR-50, BR-51): what is about to arrive, today's
 * shipments by window, and WIP boxes ready for finishing / machining. Read-only.
 */
export async function getWarehouseBoard(db: PrismaClient, now: Date): Promise<WarehouseBoard> {
  const timeZone = plantTimeZone(await getShiftHistory(db));
  const { date: plantDate, start: dayStart, end: dayEnd } = plantDayBounds(now, timeZone);

  const [onTheWay, atLastStep, shipments, unscheduledDrafts, wipBoxes] = await Promise.all([
    db.load.aggregate({
      where: { trashedAt: null, inventoryState: "PRE_WAREHOUSE" },
      _count: true,
      _sum: { quantity: true },
    }),
    db.$queryRaw<{ loads: bigint; pieces: bigint | null }[]>`
      SELECT count(*) AS loads, sum(l.quantity) AS pieces
      FROM load l
      JOIN load_route_step c ON c.id = l.current_step_id
      WHERE l.trashed_at IS NULL
        AND l.inventory_state = 'PRODUCTION'
        AND l.workflow_state IN ('IN_PROCESS', 'WAITING')
        AND l.quantity > 0
        AND NOT EXISTS (
          SELECT 1 FROM load_route_step n
          WHERE n.load_id = l.id AND n.position > c.position AND n.status = 'PENDING'
            AND n.process_code_snapshot <> ${SHIP_PROCESS_CODE} -- BR-54: SHIP is done at the dock
        )`,
    db.shipment.findMany({
      where: {
        status: { in: ["DRAFT", "SHIPPED"] },
        windowStart: { gte: dayStart, lt: dayEnd },
        dock: { not: null },
      },
      orderBy: [{ windowStart: "asc" }, { dock: "asc" }],
      include: {
        items: {
          select: {
            quantity: true,
            loadedAt: true,
            shopOrderSnapshot: true,
            partNumberSnapshot: true,
          },
        },
      },
    }),
    db.shipment.count({ where: { status: "DRAFT", windowStart: null } }),
    db.warehouseBox.findMany({
      where: { kind: "WIP", removedAt: null },
      select: { partNumber: true, wipStepSeq: true, pieces: true },
    }),
  ]);

  // Current route of every part number that has WIP boxes, with each step's department.
  const parts = [...new Set(wipBoxes.map((b) => b.partNumber).filter((p): p is string => !!p))];
  const routes = await db.productRouteVersion.findMany({
    where: { isCurrent: true, product: { partNumber: { in: parts } } },
    select: {
      product: { select: { partNumber: true } },
      steps: {
        select: {
          sequence: true,
          process: { select: { code: true, department: true, name: true } },
        },
      },
    },
  });
  const routeOf = new Map<string, RouteStepRef[]>();
  const processName = new Map<string, string | null>();
  for (const r of routes) {
    routeOf.set(
      r.product.partNumber,
      r.steps.map((s) => {
        processName.set(s.process.code, s.process.name);
        return {
          sequence: s.sequence,
          processCode: s.process.code,
          department: s.process.department,
        };
      }),
    );
  }

  const wip: Record<WipReadiness, ReadinessGroup> = {
    ACABADO: emptyGroup(),
    MAQUINADO: emptyGroup(),
    OTRO: emptyGroup(),
    SIN_DATO: emptyGroup(),
  };
  const perProcess = new Map<WipReadiness, Map<string, { boxes: number; pieces: number }>>();
  const perPart = new Map<WipReadiness, Map<string, { boxes: number; pieces: number }>>();
  for (const b of wipBoxes) {
    const { readiness, next } = wipReadiness(
      b.partNumber ? (routeOf.get(b.partNumber) ?? null) : null,
      b.wipStepSeq,
    );
    const g = wip[readiness];
    g.boxes += 1;
    if (b.pieces === null) g.boxesWithoutPieces += 1;
    else g.pieces += b.pieces;
    const byPn = perPart.get(readiness) ?? new Map();
    perPart.set(readiness, byPn);
    const pn = byPn.get(b.partNumber ?? "Sin número de parte") ?? { boxes: 0, pieces: 0 };
    pn.boxes += 1;
    pn.pieces += b.pieces ?? 0;
    byPn.set(b.partNumber ?? "Sin número de parte", pn);
    if (next) {
      const byCode = perProcess.get(readiness) ?? new Map();
      perProcess.set(readiness, byCode);
      const p = byCode.get(next.processCode) ?? { boxes: 0, pieces: 0 };
      p.boxes += 1;
      p.pieces += b.pieces ?? 0;
      byCode.set(next.processCode, p);
    }
  }
  for (const [readiness, byPn] of perPart) {
    wip[readiness].byPartNumber = [...byPn]
      .map(([partNumber, v]) => ({ partNumber, ...v }))
      .sort((a, b) => b.boxes - a.boxes || a.partNumber.localeCompare(b.partNumber));
  }
  for (const [readiness, byCode] of perProcess) {
    wip[readiness].byProcess = [...byCode]
      .map(([code, v]) => ({ code, name: processName.get(code) ?? null, ...v }))
      .sort((a, b) => b.boxes - a.boxes || a.code.localeCompare(b.code));
  }

  return {
    generatedAt: now.toISOString(),
    plantDate,
    timeZone,
    incoming: {
      onTheWay: { loads: onTheWay._count, pieces: onTheWay._sum.quantity ?? 0 },
      atLastStep: {
        loads: Number(atLastStep[0]?.loads ?? 0),
        pieces: Number(atLastStep[0]?.pieces ?? 0),
      },
    },
    shipments: shipments.map((s) => ({
      id: s.id,
      number: s.number,
      customer: s.customer,
      dock: s.dock!,
      windowStart: s.windowStart!.toISOString(),
      windowEnd: s.windowEnd!.toISOString(),
      phase: windowPhase(now, s.windowStart!, s.windowEnd!),
      originalWindow:
        s.originalWindowStart && s.originalWindowEnd
          ? { start: s.originalWindowStart.toISOString(), end: s.originalWindowEnd.toISOString() }
          : null,
      status: s.status as "DRAFT" | "SHIPPED",
      boxes: s.items.length,
      pieces: s.items.reduce((a, i) => a + i.quantity, 0),
      loaded: shipmentReadiness(s.items, s.confirmationPrintedAt).loaded,
      printed: s.confirmationPrintedAt !== null,
      content: contentBySoPn(
        s.items.map((i) => ({
          shopOrder: i.shopOrderSnapshot,
          partNumber: i.partNumberSnapshot,
          quantity: i.quantity,
          loadedAt: i.loadedAt,
        })),
      ),
    })),
    unscheduledDrafts,
    wip,
  };
}
