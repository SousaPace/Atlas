import { periodBounds } from "@/domain/stats/filters";
import { Prisma, type PrismaClient } from "@/generated/prisma/client";
import { pnCond, positionAt, qtyAt, round2, type StatsScope } from "./scope";

export const STAGES = ["PRODUCTION", "PRE_WAREHOUSE", "WAREHOUSE"] as const;
export type Stage = (typeof STAGES)[number];
export const STAGE_LABELS: Record<Stage, string> = {
  PRODUCTION: "Producción",
  PRE_WAREHOUSE: "Por entrar a almacén",
  WAREHOUSE: "Almacén",
};

/** Live inventory right now: same definition as the admin dashboard. Value at CURRENT price. */
export async function currentInventory(db: PrismaClient, s: StatsScope) {
  const procCond = s.processCode
    ? Prisma.sql`l.inventory_state = 'PRODUCTION' AND st.process_code_snapshot = ${s.processCode}`
    : Prisma.sql`TRUE`;
  const rows = await db.$queryRaw<
    {
      stage: Stage;
      part_number: string;
      description: string;
      process_code: string | null;
      process_name: string | null;
      loads: bigint;
      pieces: bigint;
      value: string;
      unpriced: bigint;
    }[]
  >`
    SELECT l.inventory_state::text AS stage, p.part_number, p.description,
           st.process_code_snapshot AS process_code, st.process_name_snapshot AS process_name,
           count(*) AS loads, sum(l.quantity) AS pieces,
           coalesce(sum(l.quantity * product_price_at(p.id, ${s.now})), 0)::text AS value,
           coalesce(sum(l.quantity) FILTER (WHERE product_price_at(p.id, ${s.now}) IS NULL), 0) AS unpriced
      FROM load l
      JOIN product p ON p.id = l.product_id
      LEFT JOIN load_route_step st ON st.id = l.current_step_id
     WHERE l.workflow_state NOT IN ('DEPLETED', 'CLOSED') AND l.inventory_state <> 'OUT'
       AND l.quantity > 0 AND ${pnCond(Prisma.sql`l`, s)} AND ${procCond}
     GROUP BY 1, 2, 3, 4, 5`;
  const r = rows.map((x) => ({
    stage: x.stage,
    pn: x.part_number,
    description: x.description ?? "",
    processCode: x.process_code,
    processName: x.process_name,
    loads: Number(x.loads),
    pieces: Number(x.pieces),
    value: Number(x.value),
    unpriced: Number(x.unpriced),
  }));

  const byStage = STAGES.map((stage) => {
    const g = r.filter((x) => x.stage === stage);
    return {
      stage,
      label: STAGE_LABELS[stage],
      loads: g.reduce((a, x) => a + x.loads, 0),
      pieces: g.reduce((a, x) => a + x.pieces, 0),
      value: round2(g.reduce((a, x) => a + x.value, 0)),
      unpricedPieces: g.reduce((a, x) => a + x.unpriced, 0),
    };
  });

  const pnMap = new Map<
    string,
    { pn: string; description: string; pieces: number; value: number } & Record<Stage, number>
  >();
  for (const x of r) {
    const g = pnMap.get(x.pn) ?? {
      pn: x.pn,
      description: x.description,
      pieces: 0,
      value: 0,
      PRODUCTION: 0,
      PRE_WAREHOUSE: 0,
      WAREHOUSE: 0,
    };
    g.pieces += x.pieces;
    g.value = round2(g.value + x.value);
    g[x.stage] += x.pieces;
    pnMap.set(x.pn, g);
  }

  const procMap = new Map<string, { code: string; name: string; loads: number; pieces: number }>();
  for (const x of r.filter((y) => y.stage === "PRODUCTION" && y.processCode)) {
    const g = procMap.get(x.processCode!) ?? {
      code: x.processCode!,
      name: x.processName ?? "",
      loads: 0,
      pieces: 0,
    };
    g.loads += x.loads;
    g.pieces += x.pieces;
    procMap.set(x.processCode!, g);
  }

  return {
    totals: {
      loads: byStage.reduce((a, x) => a + x.loads, 0),
      pieces: byStage.reduce((a, x) => a + x.pieces, 0),
      value: round2(byStage.reduce((a, x) => a + x.value, 0)),
      /** D9: pieces without a price are not valued; value is incomplete when > 0. */
      unpricedPieces: byStage.reduce((a, x) => a + x.unpricedPieces, 0),
    },
    byStage,
    byPn: [...pnMap.values()].sort((a, b) => b.pieces - a.pieces),
    byProcess: [...procMap.values()].sort((a, b) => a.code.localeCompare(b.code)),
  };
}
export type CurrentInventory = Awaited<ReturnType<typeof currentInventory>>;

/**
 * Inventory at the END of each bucket, rebuilt from the event log (quantity and position of
 * every load at that instant). Buckets that have not started yet are omitted; the running one
 * is measured "now". Value at CURRENT price (DATA GAP: no price history).
 */
export async function inventoryEvolution(db: PrismaClient, s: StatsScope) {
  const points = s.buckets
    .map((b) => {
      const end = periodBounds({ fromDate: b.fromDate, toDate: b.toDate }, s.timeZone).to;
      const start = periodBounds({ fromDate: b.fromDate, toDate: b.fromDate }, s.timeZone).from;
      return { key: b.key, label: b.label, start, at: end < s.now ? end : s.now };
    })
    .filter((p) => p.start <= s.now);
  if (!points.length) return [];

  const procCond = s.processCode
    ? Prisma.sql`x.stage = 'PRODUCTION' AND x.process = ${s.processCode}`
    : Prisma.sql`TRUE`;
  const rows = await db.$queryRaw<
    { key: string; stage: Stage; loads: bigint; pieces: bigint; value: string; unpriced: bigint }[]
  >`
    SELECT b.key, x.stage, count(*) AS loads, sum(x.qty) AS pieces,
           coalesce(sum(x.qty * product_price_at(p.id, b.at)), 0)::text AS value,
           coalesce(sum(x.qty) FILTER (WHERE product_price_at(p.id, b.at) IS NULL), 0) AS unpriced
      FROM unnest(${points.map((p) => p.key)}::text[],
                  ${points.map((p) => p.at.toISOString())}::text[]::timestamptz[]) AS b(key, at)
     CROSS JOIN load l
      JOIN product p ON p.id = l.product_id
     CROSS JOIN LATERAL (SELECT ${qtyAt(Prisma.sql`l`, Prisma.sql`b.at`)} AS qty,
                                ${positionAt(Prisma.sql`l`, Prisma.sql`b.at`)} AS pos) y
     CROSS JOIN LATERAL (SELECT split_part(y.pos, '|', 1) AS stage,
                                split_part(y.pos, '|', 2) AS process, y.qty) x
     WHERE y.qty > 0 AND ${pnCond(Prisma.sql`l`, s)} AND ${procCond}
     GROUP BY b.key, x.stage`;

  return points.map((p) => {
    const at = (stage: Stage) => rows.find((r) => r.key === p.key && r.stage === stage);
    const byStage = Object.fromEntries(
      STAGES.map((st) => [st, Number(at(st)?.pieces ?? 0)]),
    ) as Record<Stage, number>;
    return {
      key: p.key,
      label: p.label,
      at: p.at.toISOString(),
      ...byStage,
      pieces: STAGES.reduce((a, st) => a + byStage[st], 0),
      value: round2(STAGES.reduce((a, st) => a + Number(at(st)?.value ?? 0), 0)),
      unpricedPieces: STAGES.reduce((a, st) => a + Number(at(st)?.unpriced ?? 0), 0),
    };
  });
}
export type InventoryEvolution = Awaited<ReturnType<typeof inventoryEvolution>>;
