import { Prisma, type PrismaClient } from "@/generated/prisma/client";
import {
  bucketOf,
  groupReasons,
  inPeriod,
  pnCond,
  processCond,
  round2,
  userCond,
  type StatsScope,
} from "./scope";

/**
 * Two different things, never mixed (BR-07 / Scrap):
 * - COUNT LOSS: a Cycle Counter decrease (QUANTITY_ADJUSTED, cause DECREASE_BY_CC).
 * - SCRAP: declared by Quality/Admin (SCRAP_RECORDED / scrap_record).
 * Value at CURRENT price — DATA GAP: loss and scrap events carry no price snapshot.
 */
type LossRow = {
  kind: "COUNT" | "SCRAP";
  at: Date;
  loadCode: string;
  pn: string;
  /** null = no price configured at that date (value unknown, never 0). */
  unitPrice: number | null;
  pieces: number;
  process: string;
  reason: string;
  reasonId: string | null;
  user: string;
};

export async function lossRows(db: PrismaClient, s: StatsScope): Promise<LossRow[]> {
  const count = await db.$queryRaw<
    {
      at: Date;
      code: string;
      part_number: string;
      unit_price: string | null;
      pieces: number;
      process: string | null;
      reason: string | null;
      reason_id: string | null;
      username: string;
    }[]
  >`
    SELECT e.occurred_at AS at, l.code, p.part_number,
           product_price_at(p.id, e.occurred_at)::text AS unit_price,
           -((e.payload->>'delta')::int) AS pieces, e.payload->>'processCode' AS process,
           coalesce(rs.label, e.payload->>'reason') AS reason, rs.id AS reason_id, u.username
      FROM load_event e
      JOIN load l ON l.id = e.load_id
      JOIN product p ON p.id = l.product_id
      JOIN app_user u ON u.id = e.actor_id
      LEFT JOIN reason rs ON rs.id::text = e.payload->>'reasonId'
     WHERE e.type = 'QUANTITY_ADJUSTED' AND e.payload->>'cause' = 'DECREASE_BY_CC'
       AND ${inPeriod(Prisma.sql`e.occurred_at`, s)} AND ${pnCond(Prisma.sql`l`, s)}
       AND ${processCond(Prisma.sql`(e.payload->>'processCode')`, s)}
       AND ${userCond(Prisma.sql`e.actor_id`, s)}`;
  const scrap = await db.$queryRaw<
    {
      at: Date;
      code: string;
      part_number: string;
      unit_price: string | null;
      pieces: number;
      process: string;
      reason: string;
      reason_id: string | null;
      username: string;
    }[]
  >`
    SELECT sr.created_at AS at, l.code, p.part_number,
           product_price_at(p.id, sr.created_at)::text AS unit_price,
           sr.quantity AS pieces, coalesce(st.process_code_snapshot, sr.location) AS process,
           coalesce(rs.label, sr.reason) AS reason, sr.reason_id, u.username
      FROM scrap_record sr
      LEFT JOIN reason rs ON rs.id = sr.reason_id
      JOIN load l ON l.id = sr.load_id
      JOIN product p ON p.id = l.product_id
      JOIN app_user u ON u.id = sr.user_id
      LEFT JOIN load_route_step st ON st.id = sr.route_step_id
     WHERE ${inPeriod(Prisma.sql`sr.created_at`, s)} AND ${pnCond(Prisma.sql`l`, s)}
       AND ${processCond(Prisma.sql`st.process_code_snapshot`, s)}
       AND ${userCond(Prisma.sql`sr.user_id`, s)}`;
  return [
    ...count.map((r) => ({
      kind: "COUNT" as const,
      at: r.at,
      loadCode: r.code,
      pn: r.part_number,
      unitPrice: r.unit_price === null ? null : Number(r.unit_price),
      pieces: r.pieces,
      process: r.process ?? "Sin proceso",
      reason: r.reason ?? "Sin motivo",
      reasonId: r.reason_id,
      user: r.username,
    })),
    ...scrap.map((r) => ({
      kind: "SCRAP" as const,
      at: r.at,
      loadCode: r.code,
      pn: r.part_number,
      unitPrice: r.unit_price === null ? null : Number(r.unit_price),
      pieces: r.pieces,
      process: r.process,
      reason: r.reason,
      reasonId: r.reason_id,
      user: r.username,
    })),
  ];
}

/** Values only add pieces with a known price; the rest are counted in *Unpriced (D9). */
type Split = {
  countPieces: number;
  scrapPieces: number;
  countValue: number;
  scrapValue: number;
  unpricedPieces: number;
};
const empty = (): Split => ({
  countPieces: 0,
  scrapPieces: 0,
  countValue: 0,
  scrapValue: 0,
  unpricedPieces: 0,
});
function add(acc: Split, r: LossRow) {
  const v = r.unitPrice === null ? 0 : r.pieces * r.unitPrice;
  if (r.unitPrice === null) acc.unpricedPieces += r.pieces;
  if (r.kind === "COUNT") {
    acc.countPieces += r.pieces;
    acc.countValue = round2(acc.countValue + v);
  } else {
    acc.scrapPieces += r.pieces;
    acc.scrapValue = round2(acc.scrapValue + v);
  }
  return acc;
}
function groupBy(rows: LossRow[], key: (r: LossRow) => string) {
  const m = new Map<string, Split>();
  for (const r of rows) m.set(key(r), add(m.get(key(r)) ?? empty(), r));
  return [...m.entries()]
    .map(([k, v]) => ({ key: k, ...v, pieces: v.countPieces + v.scrapPieces }))
    .sort((a, b) => b.pieces - a.pieces);
}

export async function getLossStats(db: PrismaClient, s: StatsScope) {
  const rows = await lossRows(db, s);
  const totals = rows.reduce(add, empty());
  // Approved increases are shown apart, never netted against losses.
  const increases = await db.$queryRaw<{ pieces: bigint | null; n: bigint }[]>`
    SELECT sum((e.payload->>'delta')::int) AS pieces, count(*) AS n
      FROM load_event e JOIN load l ON l.id = e.load_id
     WHERE e.type = 'QUANTITY_ADJUSTED' AND e.payload->>'cause' = 'INCREASE_APPROVED'
       AND ${inPeriod(Prisma.sql`e.occurred_at`, s)} AND ${pnCond(Prisma.sql`l`, s)}
       AND ${processCond(Prisma.sql`(e.payload->>'processCode')`, s)}`;
  const perBucket = new Map(groupBy(rows, (r) => bucketOf(r.at, s)).map((g) => [g.key, g]));
  return {
    totals: { ...totals, pieces: totals.countPieces + totals.scrapPieces },
    events: {
      count: rows.filter((r) => r.kind === "COUNT").length,
      scrap: rows.filter((r) => r.kind === "SCRAP").length,
    },
    increases: { pieces: Number(increases[0]?.pieces ?? 0), count: Number(increases[0]?.n ?? 0) },
    series: s.buckets.map((b) => ({
      key: b.key,
      label: b.label,
      countPieces: perBucket.get(b.key)?.countPieces ?? 0,
      scrapPieces: perBucket.get(b.key)?.scrapPieces ?? 0,
    })),
    byPn: groupBy(rows, (r) => r.pn),
    byProcess: groupBy(rows, (r) => r.process),
    byLoad: groupBy(rows, (r) => r.loadCode).slice(0, 25),
    countReasons: groupReasons(
      rows.filter((r) => r.kind === "COUNT"),
      (r) => r.reason,
      (r) => r.pieces,
      (r) => r.reasonId,
    ),
    scrapReasons: groupReasons(
      rows.filter((r) => r.kind === "SCRAP"),
      (r) => r.reason,
      (r) => r.pieces,
      (r) => r.reasonId,
    ),
  };
}
export type LossStats = Awaited<ReturnType<typeof getLossStats>>;
