import { Prisma, type PrismaClient } from "@/generated/prisma/client";
import { producedRows } from "./production";
import { inPeriod, pct, pnCond, processCond, round1, type StatsScope } from "./scope";

/**
 * Time in a process = arrival at the step → step completed (all required seals).
 * There is no "process started" action (BR-09 pending), so this includes any queue time
 * before work began. Targets are the step's frozen targetMinutes snapshot.
 */
export async function getProcessStats(db: PrismaClient, s: StatsScope) {
  const steps = await db.$queryRaw<
    {
      code: string;
      name: string;
      kind: "NORMAL" | "REWORK";
      minutes: number;
      target: number | null;
    }[]
  >`
    SELECT st.process_code_snapshot AS code, st.process_name_snapshot AS name, st.kind::text AS kind,
           extract(epoch FROM st.completed_at - st.arrived_at) / 60.0 AS minutes,
           st.target_minutes_snapshot AS target
      FROM load_route_step st
      JOIN load l ON l.id = st.load_id
     WHERE st.status = 'COMPLETED' AND st.arrived_at IS NOT NULL
       AND ${inPeriod(Prisma.sql`st.completed_at`, s)} AND ${pnCond(Prisma.sql`l`, s)}
       AND ${processCond(Prisma.sql`st.process_code_snapshot`, s)}`;

  const map = new Map<
    string,
    {
      code: string;
      name: string;
      n: number;
      total: number;
      withTarget: number;
      over: number;
      excess: number;
      target: number | null;
      mins: number[];
    }
  >();
  for (const r of steps) {
    const m = Number(r.minutes);
    const g = map.get(r.code) ?? {
      code: r.code,
      name: r.name,
      n: 0,
      total: 0,
      withTarget: 0,
      over: 0,
      excess: 0,
      target: r.target,
      mins: [],
    };
    g.n += 1;
    g.total += m;
    g.mins.push(m);
    if (r.target !== null) {
      g.withTarget += 1;
      g.target = r.target;
      if (m > r.target) {
        g.over += 1;
        g.excess += m - r.target;
      }
    }
    map.set(r.code, g);
  }
  const median = (xs: number[]) => {
    const a = [...xs].sort((x, y) => x - y);
    return a.length ? (a[(a.length - 1) >> 1] + a[a.length >> 1]) / 2 : 0;
  };
  const byProcess = [...map.values()]
    .map((g) => ({
      code: g.code,
      name: g.name,
      steps: g.n,
      avgMinutes: round1(g.total / g.n),
      medianMinutes: round1(median(g.mins)),
      targetMinutes: g.target,
      overTarget: g.over,
      overTargetPct: pct(g.over, g.withTarget),
      avgExcessMinutes: g.over ? round1(g.excess / g.over) : 0,
    }))
    .sort((a, b) => a.code.localeCompare(b.code));
  const delays = [...byProcess]
    .filter((p) => p.overTarget > 0)
    .sort(
      (a, b) =>
        (b.overTargetPct ?? 0) - (a.overTargetPct ?? 0) || b.avgExcessMinutes - a.avgExcessMinutes,
    );

  // Lead time of a load: its first event → its first warehouse entry (same set as production).
  const produced = s.processCode ? [] : await producedRows(db, s);
  const leads = produced.map((r) => (r.at.getTime() - r.startedAt.getTime()) / 60_000);

  return {
    totals: {
      steps: steps.length,
      avgMinutes: steps.length
        ? round1(steps.reduce((a, r) => a + Number(r.minutes), 0) / steps.length)
        : null,
      overTargetPct: pct(
        byProcess.reduce((a, p) => a + p.overTarget, 0),
        steps.filter((r) => r.target !== null).length,
      ),
    },
    byProcess,
    delays,
    leadTime: {
      loads: leads.length,
      avgMinutes: leads.length ? round1(leads.reduce((a, x) => a + x, 0) / leads.length) : null,
      medianMinutes: leads.length ? round1(median(leads)) : null,
      /** Lead time needs whole loads: it is not computed per process. */
      notApplicable: s.processCode !== null,
    },
    ...(await currentFlow(db, s)),
  };
}

/**
 * Current work in progress and stopped loads (snapshot "now", not time-filtered).
 * "Detenida" — provisional, BUSINESS RULE REQUIRED BR-34: open HOLD, blocked by a pending
 * quantity increase, or in its current process longer than the process target.
 */
export async function currentFlow(db: PrismaClient, s: StatsScope) {
  const rows = await db.$queryRaw<
    {
      code: string;
      revision: number;
      part_number: string;
      quantity: number;
      process_code: string;
      process_name: string;
      workflow_state: string;
      arrived_at: Date | null;
      target: number | null;
      holds: bigint;
      pending_increase: boolean;
    }[]
  >`
    SELECT l.code, l.revision, p.part_number, l.quantity, st.process_code_snapshot AS process_code,
           st.process_name_snapshot AS process_name, l.workflow_state::text AS workflow_state,
           st.arrived_at, st.target_minutes_snapshot AS target,
           (SELECT count(*) FROM hold h WHERE h.load_id = l.id AND h.released_at IS NULL) AS holds,
           EXISTS (SELECT 1 FROM quantity_discrepancy d WHERE d.load_id = l.id AND d.status = 'PENDING') AS pending_increase
      FROM load l
      JOIN product p ON p.id = l.product_id
      JOIN load_route_step st ON st.id = l.current_step_id
     WHERE l.workflow_state IN ('IN_PROCESS', 'WAITING') AND l.inventory_state = 'PRODUCTION'
       AND ${pnCond(Prisma.sql`l`, s)} AND ${processCond(Prisma.sql`st.process_code_snapshot`, s)}
     ORDER BY st.process_code_snapshot, l.code`;

  const nowMs = s.now.getTime();
  const loads = rows.map((r) => {
    const minutesHere = r.arrived_at ? (nowMs - r.arrived_at.getTime()) / 60_000 : null;
    const overTarget =
      r.workflow_state === "IN_PROCESS" &&
      r.target !== null &&
      minutesHere !== null &&
      minutesHere > r.target;
    const reasons = [
      ...(Number(r.holds) > 0 ? ["HOLD"] : []),
      ...(r.pending_increase ? ["Aumento pendiente"] : []),
      ...(overTarget ? ["Excede tiempo meta"] : []),
    ];
    return {
      code: r.code,
      revision: r.revision,
      pn: r.part_number,
      quantity: r.quantity,
      process: `${r.process_code} ${r.process_name}`,
      processCode: r.process_code,
      waiting: r.workflow_state === "WAITING",
      minutesHere: minutesHere === null ? null : Math.round(minutesHere),
      target: r.target,
      reasons,
    };
  });
  const wip = new Map<
    string,
    { code: string; name: string; loads: number; pieces: number; waiting: number; stopped: number }
  >();
  for (const l of loads) {
    const g = wip.get(l.processCode) ?? {
      code: l.processCode,
      name: l.process.slice(l.processCode.length + 1),
      loads: 0,
      pieces: 0,
      waiting: 0,
      stopped: 0,
    };
    g.loads += 1;
    g.pieces += l.quantity;
    if (l.waiting) g.waiting += 1;
    if (l.reasons.length) g.stopped += 1;
    wip.set(l.processCode, g);
  }
  return {
    wip: [...wip.values()],
    stopped: loads.filter((l) => l.reasons.length > 0),
  };
}
export type ProcessStats = Awaited<ReturnType<typeof getProcessStats>>;
