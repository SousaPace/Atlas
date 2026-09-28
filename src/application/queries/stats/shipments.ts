import { Prisma, type PrismaClient } from "@/generated/prisma/client";
import { producedRows } from "./production";
import { bucketOf, inPeriod, pnCond, round2, userCond, type StatsScope } from "./scope";

/**
 * Shipments are FOB and final (BR-24): a shipped item = pieces sold. Values use the price
 * FROZEN when the shipment was confirmed (ShipmentItem.unitPriceSnapshot / valueSnapshot);
 * returns are valued at the price of the shipment item they come from.
 */
export async function getShipmentStats(db: PrismaClient, s: StatsScope) {
  const pnSnap = s.filters.pn
    ? Prisma.sql`si.part_number_snapshot = ${s.filters.pn}`
    : Prisma.sql`TRUE`;
  const items = await db.$queryRaw<
    { shipment_id: string; at: Date; pn: string; quantity: number; value: string | null }[]
  >`
    SELECT sh.id AS shipment_id, sh.shipped_at AS at, si.part_number_snapshot AS pn, si.quantity,
           si.value_snapshot::text AS value
      FROM shipment_item si
      JOIN shipment sh ON sh.id = si.shipment_id
     WHERE sh.status = 'SHIPPED' AND ${inPeriod(Prisma.sql`sh.shipped_at`, s)} AND ${pnSnap}
       AND ${userCond(Prisma.sql`sh.shipped_by_id`, s)}`;
  const returns = await db.$queryRaw<
    { quantity: number; value: string | null; reason: string; resolution: string }[]
  >`
    SELECT cr.quantity, (cr.quantity * si.unit_price_snapshot)::text AS value,
           cr.reason::text AS reason, cr.resolution::text AS resolution
      FROM customer_return cr
      JOIN shipment_item si ON si.id = cr.shipment_item_id
     WHERE ${inPeriod(Prisma.sql`cr.created_at`, s)} AND ${pnSnap}
       AND ${userCond(Prisma.sql`cr.created_by_id`, s)}`;
  const produced = await producedRows(db, s);
  const stock = await db.$queryRaw<{ pn: string; pieces: bigint }[]>`
    SELECT p.part_number AS pn, sum(l.quantity) AS pieces
      FROM load l JOIN product p ON p.id = l.product_id
     WHERE l.inventory_state = 'WAREHOUSE' AND l.workflow_state NOT IN ('DEPLETED', 'CLOSED')
       AND ${pnCond(Prisma.sql`l`, s)}
     GROUP BY p.part_number`;

  const shippedBy = new Map<string, number>();
  const producedBy = new Map<string, number>();
  const shipmentsBy = new Map<string, Set<string>>();
  for (const i of items) {
    const k = bucketOf(i.at, s);
    shippedBy.set(k, (shippedBy.get(k) ?? 0) + i.quantity);
    shipmentsBy.set(k, (shipmentsBy.get(k) ?? new Set()).add(i.shipment_id));
  }
  for (const r of produced) {
    const k = bucketOf(r.at, s);
    producedBy.set(k, (producedBy.get(k) ?? 0) + r.qty);
  }

  const pnMap = new Map<string, { pn: string; shipped: number; value: number; stock: number }>();
  for (const i of items) {
    const g = pnMap.get(i.pn) ?? { pn: i.pn, shipped: 0, value: 0, stock: 0 };
    g.shipped += i.quantity;
    g.value = round2(g.value + Number(i.value ?? 0));
    pnMap.set(i.pn, g);
  }
  for (const r of stock) {
    const g = pnMap.get(r.pn) ?? { pn: r.pn, shipped: 0, value: 0, stock: 0 };
    g.stock = Number(r.pieces);
    pnMap.set(r.pn, g);
  }

  const count = <T>(rows: T[], key: (r: T) => string) => {
    const m = new Map<string, number>();
    for (const r of rows) m.set(key(r), (m.get(key(r)) ?? 0) + 1);
    return [...m.entries()]
      .map(([k, n]) => ({ key: k, count: n }))
      .sort((a, b) => b.count - a.count);
  };

  return {
    totals: {
      shipments: new Set(items.map((i) => i.shipment_id)).size,
      pieces: items.reduce((a, i) => a + i.quantity, 0),
      value: round2(items.reduce((a, i) => a + Number(i.value ?? 0), 0)),
      /** Items shipped before prices were frozen would have no value snapshot. */
      itemsWithoutValue: items.filter((i) => i.value === null).length,
      produced: produced.reduce((a, r) => a + r.qty, 0),
      warehouseStock: stock.reduce((a, r) => a + Number(r.pieces), 0),
    },
    series: s.buckets.map((b) => ({
      key: b.key,
      label: b.label,
      shipped: shippedBy.get(b.key) ?? 0,
      produced: producedBy.get(b.key) ?? 0,
      shipments: shipmentsBy.get(b.key)?.size ?? 0,
    })),
    byPn: [...pnMap.values()].sort((a, b) => b.shipped - a.shipped || b.stock - a.stock),
    returns: {
      count: returns.length,
      pieces: returns.reduce((a, r) => a + r.quantity, 0),
      value: round2(returns.reduce((a, r) => a + Number(r.value ?? 0), 0)),
      byReason: count(returns, (r) => r.reason),
      byResolution: count(returns, (r) => r.resolution),
    },
    /** A shipment has no process: the process filter does not apply here. */
    processNotApplicable: s.processCode !== null,
  };
}
export type ShipmentStats = Awaited<ReturnType<typeof getShipmentStats>>;
