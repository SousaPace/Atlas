import type { PrismaClient } from "@/generated/prisma/client";
import type { InventoryState } from "@/domain/states";

/**
 * BR-54 (2026-12-16): after the last production step the load goes to the warehouse and
 * Warehouse confirms it arrived ("Entrada a almacén", shown as one more step of the route, before
 * SHIP). 42SH000 SHIP is fulfilled when the box is scanned onto the truck at the dock.
 * Read model for the route tables (floor and admin).
 */
export type WarehouseEntryStage = {
  status: "PENDING" | "IN_PROCESS" | "COMPLETED";
  /** Route finished (moved toward the warehouse). */
  arrivedAt: string | null;
  /** Warehouse confirmed the entry. */
  by: string | null;
  at: string | null;
};

export type ShipScan = { by: string; at: string; shipmentNumber: string; dock: number | null };

export type RouteStages = {
  warehouseEntry: WarehouseEntryStage;
  /** Last dock scan that fulfilled SHIP (null while pending or after it was reopened). */
  shipScan: ShipScan | null;
};

const TYPES = [
  "PRE_WAREHOUSE_ENTERED",
  "WAREHOUSE_ENTERED",
  "SHIP_STEP_COMPLETED",
  "SHIP_STEP_REOPENED",
];

export async function routeStages(
  db: Pick<PrismaClient, "loadEvent" | "user">,
  load: { id: string; inventoryState: InventoryState },
): Promise<RouteStages> {
  const events = await db.loadEvent.findMany({
    where: { loadId: load.id, type: { in: TYPES } },
    orderBy: { id: "asc" },
    select: { type: true, occurredAt: true, actorId: true, payload: true },
  });
  const users = await db.user.findMany({
    where: { id: { in: [...new Set(events.map((e) => e.actorId))] } },
    select: { id: true, displayName: true },
  });
  const name = (id: string) => users.find((u) => u.id === id)?.displayName ?? "—";
  const last = (type: string) => events.filter((e) => e.type === type).at(-1) ?? null;

  const routeDone = last("PRE_WAREHOUSE_ENTERED");
  const entered = last("WAREHOUSE_ENTERED");
  const status: WarehouseEntryStage["status"] =
    load.inventoryState === "PRODUCTION"
      ? "PENDING"
      : load.inventoryState === "PRE_WAREHOUSE"
        ? "IN_PROCESS"
        : "COMPLETED";

  const shipEvents = events.filter(
    (e) => e.type === "SHIP_STEP_COMPLETED" || e.type === "SHIP_STEP_REOPENED",
  );
  const lastShip = shipEvents.at(-1);
  const p = (lastShip?.payload ?? {}) as { shipmentNumber?: string; dock?: number };

  return {
    warehouseEntry: {
      status,
      arrivedAt: routeDone?.occurredAt.toISOString() ?? null,
      by: status === "COMPLETED" && entered ? name(entered.actorId) : null,
      at: status === "COMPLETED" && entered ? entered.occurredAt.toISOString() : null,
    },
    shipScan:
      lastShip?.type === "SHIP_STEP_COMPLETED"
        ? {
            by: name(lastShip.actorId),
            at: lastShip.occurredAt.toISOString(),
            shipmentNumber: p.shipmentNumber ?? "—",
            dock: p.dock ?? null,
          }
        : null,
  };
}
