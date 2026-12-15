import { parseScannedCode } from "@/domain/ids";
import type { PrismaClient } from "@/generated/prisma/client";

/** Read models for shipments and returns screens. */

export async function listShipments(db: PrismaClient) {
  const rows = await db.shipment.findMany({
    orderBy: { createdAt: "desc" },
    take: 100,
    include: { items: { select: { quantity: true, valueSnapshot: true } } },
  });
  return rows.map((s) => ({
    id: s.id,
    number: s.number,
    customer: s.customer,
    status: s.status,
    dock: s.dock,
    windowStart: s.windowStart?.toISOString() ?? null,
    windowEnd: s.windowEnd?.toISOString() ?? null,
    createdAt: s.createdAt.toISOString(),
    shippedAt: s.shippedAt?.toISOString() ?? null,
    items: s.items.length,
    pieces: s.items.reduce((a, i) => a + i.quantity, 0),
    value: s.items.reduce((a, i) => a + Number(i.valueSnapshot ?? 0), 0),
  }));
}

export async function getShipment(db: PrismaClient, id: string) {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  const s = await db.shipment.findUnique({
    where: { id },
    include: {
      items: {
        orderBy: { addedAt: "asc" },
        include: {
          load: { select: { quantity: true, inventoryState: true } },
          returns: { select: { quantity: true } },
        },
      },
    },
  });
  if (!s) return null;
  const users = await db.user.findMany({
    where: {
      id: { in: [s.createdById, s.shippedById, s.cancelledById].filter((x): x is string => !!x) },
    },
    select: { id: true, displayName: true },
  });
  const name = (id: string | null) => users.find((u) => u.id === id)?.displayName ?? null;
  return {
    id: s.id,
    number: s.number,
    customer: s.customer,
    status: s.status,
    dock: s.dock,
    windowStart: s.windowStart?.toISOString() ?? null,
    windowEnd: s.windowEnd?.toISOString() ?? null,
    createdAt: s.createdAt.toISOString(),
    createdBy: name(s.createdById),
    shippedAt: s.shippedAt?.toISOString() ?? null,
    shippedBy: name(s.shippedById),
    cancelledAt: s.cancelledAt?.toISOString() ?? null,
    confirmationPrintedAt: s.confirmationPrintedAt?.toISOString() ?? null,
    items: s.items.map((i) => ({
      loadedAt: i.loadedAt?.toISOString() ?? null,
      id: i.id,
      loadCode: i.loadCodeSnapshot,
      partNumber: i.partNumberSnapshot,
      shopOrder: i.shopOrderSnapshot,
      quantity: i.quantity,
      loadStock: i.load.quantity,
      loadInWarehouse: i.load.inventoryState === "WAREHOUSE",
      unitPrice: i.unitPriceSnapshot ? Number(i.unitPriceSnapshot) : null,
      value: i.valueSnapshot ? Number(i.valueSnapshot) : null,
      returned: i.returns.reduce((a, r) => a + r.quantity, 0),
    })),
  };
}

export type ShipmentDetail = NonNullable<Awaited<ReturnType<typeof getShipment>>>;

/** Shipped items of a load that can still receive returns. */
export async function getReturnCandidates(db: PrismaClient, rawCode: string) {
  const code = parseScannedCode(rawCode);
  if (!code) return null;
  const load = await db.load.findUnique({
    where: { code },
    select: {
      code: true,
      product: { select: { partNumber: true } },
      shopOrder: { select: { number: true } },
      shipmentItems: {
        where: { shipment: { status: "SHIPPED" } },
        include: { shipment: true, returns: { select: { quantity: true } } },
        orderBy: { shipment: { shippedAt: "desc" } },
      },
    },
  });
  if (!load) return null;
  return {
    code: load.code,
    partNumber: load.product.partNumber,
    shopOrder: load.shopOrder.number,
    items: load.shipmentItems.map((i) => {
      const returned = i.returns.reduce((a, r) => a + r.quantity, 0);
      return {
        itemId: i.id,
        shipmentNumber: i.shipment.number,
        customer: i.shipment.customer,
        shippedAt: i.shipment.shippedAt?.toISOString() ?? null,
        shipped: i.quantity,
        returned,
        available: i.quantity - returned,
      };
    }),
  };
}

export async function listReturns(db: PrismaClient) {
  const rows = await db.customerReturn.findMany({
    orderBy: { createdAt: "desc" },
    take: 100,
    include: {
      resultingLoad: { select: { code: true, quantity: true } },
      originalLoad: { select: { code: true } },
      shipmentItem: { select: { shipment: { select: { number: true } } } },
    },
  });
  return rows.map((r) => ({
    id: r.id,
    returnLoadCode: r.resultingLoad.code,
    originalCode: r.originalLoad.code,
    shipmentNumber: r.shipmentItem.shipment.number,
    quantity: r.quantity,
    reason: r.reason,
    resolution: r.resolution,
    createdAt: r.createdAt.toISOString(),
  }));
}
