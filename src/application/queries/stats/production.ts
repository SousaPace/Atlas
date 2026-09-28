import { plantDateOf, type ScheduleSource } from "@/domain/shifts";
import { attainment, targetsForBuckets, type TargetRow } from "@/domain/stats/targets";
import { Prisma, type PrismaClient } from "@/generated/prisma/client";
import {
  bucketOf,
  inPeriod,
  pct,
  pnCond,
  processCond,
  qtyAfterEvent,
  round2,
  type StatsScope,
} from "./scope";

/**
 * "Producción" = pieces that ENTER THE WAREHOUSE (WAREHOUSE_ENTERED), with the load's quantity
 * at that moment. Provisional — BUSINESS RULE REQUIRED BR-32 (docs/DESIGN.md §8.2):
 * - only the FIRST warehouse entry of each load counts (a re-entry after rework is not new
 *   production);
 * - return loads (customer returns restocked to the warehouse) are not production;
 * - a rework child split off a parent that had already entered the warehouse is not counted
 *   again (those pieces were already produced).
 */
export type ProducedRow = {
  loadId: string;
  code: string;
  productId: string;
  partNumber: string;
  description: string;
  unitPrice: number | null;
  qty: number;
  at: Date;
  startedAt: Date;
};

export async function producedRows(db: PrismaClient, s: StatsScope): Promise<ProducedRow[]> {
  const rows = await db.$queryRaw<
    {
      load_id: string;
      code: string;
      product_id: string;
      part_number: string;
      description: string | null;
      unit_price: string | null;
      qty: number | null;
      at: Date;
      started_at: Date;
    }[]
  >`
    WITH first_wh AS (
      SELECT DISTINCT ON (e.load_id) e.id, e.load_id, e.occurred_at
        FROM load_event e
       WHERE e.type = 'WAREHOUSE_ENTERED'
       ORDER BY e.load_id, e.id)
    SELECT l.id AS load_id, l.code, p.id AS product_id, p.part_number, p.description,
           product_price_at(p.id, f.occurred_at)::text AS unit_price, f.occurred_at AS at,
           ${qtyAfterEvent(Prisma.sql`f`)} AS qty,
           (SELECT min(c.occurred_at) FROM load_event c WHERE c.load_id = l.id) AS started_at
      FROM first_wh f
      JOIN load l ON l.id = f.load_id
      JOIN product p ON p.id = l.product_id
     WHERE ${inPeriod(Prisma.sql`f.occurred_at`, s)} AND ${pnCond(Prisma.sql`l`, s)}
       AND NOT EXISTS (SELECT 1 FROM customer_return cr WHERE cr.resulting_load_id = l.id)
       AND NOT EXISTS (
         SELECT 1 FROM load_event sp
           JOIN load_event pw ON pw.load_id = (sp.payload->>'parentLoadId')::uuid
          WHERE sp.load_id = l.id AND sp.type = 'LOAD_SPLIT_CREATED'
            AND pw.type = 'WAREHOUSE_ENTERED' AND pw.id < sp.id)
     ORDER BY f.occurred_at`;
  return rows.map((r) => ({
    loadId: r.load_id,
    code: r.code,
    productId: r.product_id,
    partNumber: r.part_number,
    description: r.description ?? "",
    unitPrice: r.unit_price === null ? null : Number(r.unit_price),
    qty: r.qty ?? 0,
    at: r.at,
    startedAt: r.started_at,
  }));
}

export async function loadTargets(db: PrismaClient): Promise<TargetRow[]> {
  const rows = await db.productionTarget.findMany({
    include: { process: { select: { code: true } } },
  });
  return rows.map((t) => ({
    period: t.period,
    productId: t.productId,
    shiftName: t.shiftName,
    processCode: t.process?.code ?? null,
    quantity: t.quantity,
    effectiveFrom: t.effectiveFrom.toISOString().slice(0, 10),
  }));
}

export type ProductionTargetInfo =
  | { kind: "OK"; produced: number; target: number; pct: number; composite: boolean }
  | { kind: "NONE"; reason: string };

/** Finished production (BR-32) against the targets that answer the current filters (BR-40). */
export function productionAgainstTarget(
  s: StatsScope,
  produced: ProducedRow[],
  targets: TargetRow[],
  schedule: ScheduleSource,
) {
  const perBucket = new Map<string, number>();
  for (const r of produced) {
    const k = bucketOf(r.at, s);
    perBucket.set(k, (perBucket.get(k) ?? 0) + r.qty);
  }
  const t = targetsForBuckets(
    s.buckets,
    s.filters.grain,
    targets,
    { productId: s.productId, shiftName: s.filters.shift, processCode: null },
    schedule,
  );
  const series = s.buckets.map((b, i) => ({
    key: b.key,
    label: b.label,
    partial: b.partial,
    pieces: perBucket.get(b.key) ?? 0,
    target: t[i]?.quantity ?? null,
    composite: t[i]?.composite ?? false,
  }));
  const today = plantDateOf(s.now, s.timeZone);
  const a = attainment(series, today);
  const info: ProductionTargetInfo = a
    ? { kind: "OK", ...a, composite: series.some((x) => x.key <= today && x.composite) }
    : {
        kind: "NONE",
        reason:
          "No hay meta configurada para esta combinación y agrupación (las metas nunca se convierten entre día, semana y mes ni se reparten).",
      };
  return { series, target: info };
}

export async function getProductionStats(
  db: PrismaClient,
  s: StatsScope,
  schedule: ScheduleSource,
) {
  const [produced, targets] = await Promise.all([producedRows(db, s), loadTargets(db)]);
  const { series, target } = productionAgainstTarget(s, produced, targets, schedule);
  const today = plantDateOf(s.now, s.timeZone);
  /** Target of a process over the started buckets of the period (null = none configured). */
  const processTarget = (code: string) => {
    const per = targetsForBuckets(
      s.buckets.filter((b) => b.key <= today),
      s.filters.grain,
      targets,
      { productId: s.productId, shiftName: s.filters.shift, processCode: code },
      schedule,
    );
    const known = per.filter((x) => x !== null);
    return known.length ? known.reduce((a, x) => a + x!.quantity, 0) : null;
  };

  const byPnMap = new Map<
    string,
    { pn: string; description: string; pieces: number; loads: number }
  >();
  for (const r of produced) {
    const g = byPnMap.get(r.partNumber) ?? {
      pn: r.partNumber,
      description: r.description ?? "",
      pieces: 0,
      loads: 0,
    };
    g.pieces += r.qty;
    g.loads += 1;
    byPnMap.set(r.partNumber, g);
  }

  // Pieces through each process: quantity at PROCESS_COMPLETED (both seals given).
  const byProcess = await db.$queryRaw<
    { code: string; name: string; pieces: bigint; rework_pieces: bigint; steps: bigint }[]
  >`
    SELECT st.process_code_snapshot AS code, min(st.process_name_snapshot) AS name,
           coalesce(sum(x.qty), 0) AS pieces,
           coalesce(sum(x.qty) FILTER (WHERE st.kind = 'REWORK'), 0) AS rework_pieces,
           count(*) AS steps
      FROM load_event e
      JOIN load l ON l.id = e.load_id
      JOIN load_route_step st ON st.id = (e.payload->>'stepId')::uuid
      CROSS JOIN LATERAL (SELECT ${qtyAfterEvent(Prisma.sql`e`)} AS qty) x
     WHERE e.type = 'PROCESS_COMPLETED'
       AND ${inPeriod(Prisma.sql`e.occurred_at`, s)} AND ${pnCond(Prisma.sql`l`, s)}
       AND ${processCond(Prisma.sql`st.process_code_snapshot`, s)}
     GROUP BY st.process_code_snapshot
     ORDER BY st.process_code_snapshot`;

  const pieces = produced.reduce((a, r) => a + r.qty, 0);
  return {
    totals: {
      pieces,
      loads: produced.length,
      value: round2(produced.reduce((a, r) => a + r.qty * (r.unitPrice ?? 0), 0)),
      // D9: pieces without price are not valued at 0; the value is incomplete when > 0.
      unpricedPieces: produced.filter((r) => r.unitPrice === null).reduce((a, r) => a + r.qty, 0),
    },
    target,
    series,
    byPn: [...byPnMap.values()].sort((a, b) => b.pieces - a.pieces),
    byProcess: byProcess.map((r) => {
      const target = processTarget(r.code);
      return {
        code: r.code,
        name: r.name,
        pieces: Number(r.pieces),
        reworkPieces: Number(r.rework_pieces),
        steps: Number(r.steps),
        target,
        pct: target ? pct(Number(r.pieces), target) : null,
      };
    }),
  };
}
export type ProductionStats = Awaited<ReturnType<typeof getProductionStats>>;
