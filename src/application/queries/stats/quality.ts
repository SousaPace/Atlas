import { Prisma, type PrismaClient } from "@/generated/prisma/client";
import { producedRows } from "./production";
import {
  groupReasons,
  inPeriod,
  pct,
  pnCond,
  processCond,
  qtyAt,
  round1,
  userCond,
  type StatsScope,
} from "./scope";

/** Where a HOLD happened: the process of its step, else the stage label stored with it. */
const HOLD_PLACE = Prisma.sql`coalesce(st.process_code_snapshot, h.location_snapshot)`;

export async function getQualityStats(db: PrismaClient, s: StatsScope) {
  const [holds, reworks, rcv] = await Promise.all([
    holdStats(db, s),
    reworkStats(db, s),
    rcvStats(db, s),
  ]);
  return { holds, reworks, rcv };
}
export type QualityStats = Awaited<ReturnType<typeof getQualityStats>>;

export async function holdStats(db: PrismaClient, s: StatsScope) {
  const created = await db.$queryRaw<
    {
      reason: string;
      reason_id: string | null;
      place: string;
      pieces: number;
      resolution: string | null;
      released: boolean;
    }[]
  >`
    SELECT coalesce(rs.label, h.reason) AS reason, h.reason_id, ${HOLD_PLACE} AS place,
           coalesce(${qtyAt(Prisma.sql`l`, Prisma.sql`h.created_at`)}, l.quantity) AS pieces,
           h.release_resolution::text AS resolution, h.released_at IS NOT NULL AS released
      FROM hold h
      JOIN load l ON l.id = h.load_id
      LEFT JOIN load_route_step st ON st.id = h.route_step_id
      LEFT JOIN reason rs ON rs.id = h.reason_id
     WHERE ${inPeriod(Prisma.sql`h.created_at`, s)} AND ${pnCond(Prisma.sql`l`, s)}
       AND ${processCond(Prisma.sql`st.process_code_snapshot`, s)}
       AND ${userCond(Prisma.sql`h.created_by_id`, s)}`;
  // Time in HOLD: holds RELEASED in the period (a still-open hold has no duration yet).
  const released = await db.$queryRaw<
    { n: bigint; avg_hours: number | null; max_hours: number | null }[]
  >`
    SELECT count(*) AS n,
           avg(extract(epoch FROM h.released_at - h.created_at) / 3600.0) AS avg_hours,
           max(extract(epoch FROM h.released_at - h.created_at) / 3600.0) AS max_hours
      FROM hold h
      JOIN load l ON l.id = h.load_id
      LEFT JOIN load_route_step st ON st.id = h.route_step_id
     WHERE h.released_at IS NOT NULL AND ${inPeriod(Prisma.sql`h.released_at`, s)}
       AND ${pnCond(Prisma.sql`l`, s)} AND ${processCond(Prisma.sql`st.process_code_snapshot`, s)}`;
  const active = await db.$queryRaw<
    {
      code: string;
      revision: number;
      part_number: string;
      quantity: number;
      place: string;
      reason: string;
      created_at: Date;
    }[]
  >`
    SELECT l.code, l.revision, p.part_number, l.quantity, ${HOLD_PLACE} AS place, h.reason, h.created_at
      FROM hold h
      JOIN load l ON l.id = h.load_id
      JOIN product p ON p.id = l.product_id
      LEFT JOIN load_route_step st ON st.id = h.route_step_id
     WHERE h.released_at IS NULL AND ${pnCond(Prisma.sql`l`, s)}
       AND ${processCond(Prisma.sql`st.process_code_snapshot`, s)}
     ORDER BY h.created_at`;

  const byPlace = new Map<string, number>();
  for (const h of created) byPlace.set(h.place, (byPlace.get(h.place) ?? 0) + 1);
  // A hold released before phase 5 has no stored resolution: it was a plain release.
  const resolutionOf = (h: (typeof created)[number]) =>
    h.released ? (h.resolution ?? "RELEASED") : "OPEN";
  const byResolution = new Map<string, number>();
  for (const h of created)
    byResolution.set(resolutionOf(h), (byResolution.get(resolutionOf(h)) ?? 0) + 1);
  return {
    created: created.length,
    active: active.map((a) => ({
      code: a.code,
      revision: a.revision,
      pn: a.part_number,
      quantity: a.quantity,
      place: a.place,
      reason: a.reason,
      hours: round1((s.now.getTime() - a.created_at.getTime()) / 3_600_000),
    })),
    released: {
      count: Number(released[0]?.n ?? 0),
      avgHours: released[0]?.avg_hours == null ? null : round1(Number(released[0].avg_hours)),
      maxHours: released[0]?.max_hours == null ? null : round1(Number(released[0].max_hours)),
    },
    reasons: groupReasons(
      created,
      (h) => h.reason,
      (h) => h.pieces,
      (h) => h.reason_id,
    ),
    byPlace: [...byPlace.entries()]
      .map(([place, count]) => ({ place, count }))
      .sort((a, b) => b.count - a.count),
    byResolution: [...byResolution.entries()].map(([resolution, count]) => ({ resolution, count })),
  };
}

async function reworkStats(db: PrismaClient, s: StatsScope) {
  const rows = await db.$queryRaw<
    {
      quantity: number;
      reason: string;
      reason_id: string | null;
      part_number: string;
      return_code: string;
      return_name: string;
      from_location: string | null;
      partial: boolean;
      administrative: boolean;
    }[]
  >`
    SELECT r.quantity, coalesce(rs.label, r.reason) AS reason, r.reason_id, p.part_number, pr.code AS return_code, pr.name AS return_name,
           (SELECT e.payload->>'fromLocation' FROM load_event e
             WHERE e.load_id = r.load_id AND e.type = 'REWORK_STARTED'
               AND e.payload->>'reworkId' = r.id::text LIMIT 1) AS from_location,
           r.parent_load_id IS NOT NULL AS partial, r.administrative
      FROM rework r
      JOIN load l ON l.id = r.load_id
      JOIN product p ON p.id = l.product_id
      JOIN process pr ON pr.id = r.return_to_process_id
      LEFT JOIN reason rs ON rs.id = r.reason_id
     WHERE r.status <> 'CANCELLED' AND ${inPeriod(Prisma.sql`r.requested_at`, s)}
       AND ${pnCond(Prisma.sql`l`, s)} AND ${processCond(Prisma.sql`pr.code`, s)}
       AND ${userCond(Prisma.sql`r.requested_by_id`, s)}`;
  const pieces = rows.reduce((a, r) => a + r.quantity, 0);
  // % of production that goes to rework — provisional formula (BR-35): pieces sent to rework
  // in the period ÷ pieces produced (entered the warehouse) in the same period.
  const produced = s.processCode
    ? null
    : (await producedRows(db, s)).reduce((a, r) => a + r.qty, 0);
  const tally = (key: (r: (typeof rows)[number]) => string) => {
    const m = new Map<string, { key: string; count: number; pieces: number }>();
    for (const r of rows) {
      const g = m.get(key(r)) ?? { key: key(r), count: 0, pieces: 0 };
      g.count += 1;
      g.pieces += r.quantity;
      m.set(key(r), g);
    }
    return [...m.values()].sort((a, b) => b.pieces - a.pieces);
  };
  return {
    count: rows.length,
    pieces,
    partial: rows.filter((r) => r.partial).length,
    administrative: rows.filter((r) => r.administrative).length,
    produced,
    pctOfProduction: produced === null ? null : pct(pieces, produced),
    byPn: tally((r) => r.part_number),
    byReturnProcess: tally((r) => `${r.return_code} ${r.return_name}`),
    byDetectedAt: tally((r) => r.from_location ?? "Sin dato"),
    reasons: groupReasons(
      rows,
      (r) => r.reason,
      (r) => r.quantity,
      (r) => r.reason_id,
    ),
  };
}

export async function rcvStats(db: PrismaClient, s: StatsScope) {
  // RCV happens in pre-warehouse, after the route: the process filter does not apply.
  const rows = await db.$queryRaw<
    { decision: "APPROVED" | "REJECTED"; reason: string | null; reason_id: string | null }[]
  >`
    SELECT r.decision::text AS decision, coalesce(rs.label, r.reason) AS reason, r.reason_id
      FROM rcv_review r
      JOIN load l ON l.id = r.load_id
      LEFT JOIN reason rs ON rs.id = r.reason_id
     WHERE ${inPeriod(Prisma.sql`r.created_at`, s)} AND ${pnCond(Prisma.sql`l`, s)}
       AND ${userCond(Prisma.sql`r.user_id`, s)}`;
  const approved = rows.filter((r) => r.decision === "APPROVED").length;
  const rejected = rows.length - approved;
  return {
    reviews: rows.length,
    approved,
    rejected,
    approvalPct: pct(approved, rows.length),
    rejectReasons: groupReasons(
      rows.filter((r) => r.decision === "REJECTED"),
      (r) => r.reason ?? "Sin motivo",
      () => 0,
      (r) => r.reason_id,
    ),
    notApplicable: s.processCode !== null,
  };
}
