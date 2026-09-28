import { isWorkingDay, scheduleOn, type ScheduleSource } from "../shifts";
import type { Bucket, Grain } from "./filters";

/**
 * Production targets per bucket (ProductionTarget, maintained in Configuración).
 *
 * A target SERIES is (period, PN?, shift?, process?). A row applies from its effectiveFrom until a
 * newer row of the same series; quantity null retires the series from that date (BR-40).
 *
 * Which target answers a question (period P, PN p?, shift t?, process x?) — BR-40 hierarchy:
 * 1. the exact series (P, p, t, x) in force, if any;
 * 2. otherwise the SUM of more specific series that split an unfiltered dimension: per PN when
 *    no PN is filtered, per shift when no shift is filtered (or both). Marked "composite".
 * 3. never the other way: a general target is never prorated down to a PN, shift or process.
 *
 * Unchanged from BR-33: targets are never converted between day/week/month; a DAY target only
 * applies to plant days that have shifts (and, for a shift target, that have that shift); a
 * partial bucket shows its full target; attainment only counts buckets already started.
 */
export type TargetRow = {
  period: "DAY" | "WEEK" | "MONTH";
  productId: string | null;
  shiftName: string | null;
  processCode: string | null;
  quantity: number | null;
  /** Plant date "YYYY-MM-DD". */
  effectiveFrom: string;
};

export type TargetQuery = {
  productId: string | null;
  shiftName: string | null;
  processCode: string | null;
};

export type BucketTarget = { quantity: number; composite: boolean } | null;

const PERIOD_OF: Record<Grain, TargetRow["period"]> = { dia: "DAY", semana: "WEEK", mes: "MONTH" };

const seriesKey = (t: Pick<TargetRow, "productId" | "shiftName" | "processCode">) =>
  `${t.productId ?? "*"}|${t.shiftName ?? "*"}|${t.processCode ?? "*"}`;

function isoWeekday(date: string): number {
  const [y, m, d] = date.split("-").map(Number);
  const wd = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return wd === 0 ? 7 : wd;
}

/** Quantity in force on `date` for each series of one period. */
function inForce(rows: TargetRow[], date: string): Map<string, TargetRow> {
  const out = new Map<string, TargetRow>();
  for (const r of [...rows].sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom))) {
    if (r.effectiveFrom <= date) out.set(seriesKey(r), r);
  }
  for (const [k, r] of out) if (r.quantity === null) out.delete(k);
  return out;
}

export function targetFor(
  rows: TargetRow[],
  period: TargetRow["period"],
  date: string,
  q: TargetQuery,
  schedule: ScheduleSource,
): BucketTarget {
  if (period === "DAY") {
    if (!isWorkingDay(schedule, date)) return null;
    if (q.shiftName) {
      const wd = isoWeekday(date);
      const has = scheduleOn(schedule, date).shifts.some(
        (s) => s.weekday === wd && s.name === q.shiftName,
      );
      if (!has) return null;
    }
  }
  const active = inForce(
    rows.filter((r) => r.period === period),
    date,
  );
  const exact = active.get(seriesKey(q));
  if (exact) return { quantity: exact.quantity!, composite: false };

  // More specific series along the dimensions the question leaves open.
  const parts = [...active.values()].filter(
    (r) =>
      r.processCode === q.processCode &&
      (q.productId === null ? true : r.productId === q.productId) &&
      (q.shiftName === null ? true : r.shiftName === q.shiftName) &&
      seriesKey(r) !== seriesKey(q),
  );
  // Prefer one split dimension (per PN, then per shift) before per PN × shift, never mixing
  // levels (that would double count).
  const levels: ((r: TargetRow) => boolean)[] = [
    (r) => q.productId === null && r.productId !== null && r.shiftName === q.shiftName,
    (r) => q.shiftName === null && r.shiftName !== null && r.productId === q.productId,
    (r) =>
      q.productId === null && q.shiftName === null && r.productId !== null && r.shiftName !== null,
  ];
  for (const level of levels) {
    const chosen = parts.filter(level);
    if (chosen.length)
      return { quantity: chosen.reduce((a, r) => a + r.quantity!, 0), composite: true };
  }
  return null;
}

export function targetsForBuckets(
  list: Bucket[],
  grain: Grain,
  rows: TargetRow[],
  q: TargetQuery,
  schedule: ScheduleSource,
): BucketTarget[] {
  return list.map((b) => targetFor(rows, PERIOD_OF[grain], b.key, q, schedule));
}

/**
 * Attainment over the buckets that already started (today included) and have a target.
 * Future buckets are shown with their target but never count against attainment.
 */
export function attainment(
  rows: { key: string; pieces: number; target: number | null }[],
  today: string,
): { produced: number; target: number; pct: number } | null {
  const started = rows.filter((r) => r.key <= today && r.target !== null);
  const target = started.reduce((a, r) => a + (r.target ?? 0), 0);
  if (target <= 0) return null;
  const produced = started.reduce((a, r) => a + r.pieces, 0);
  return { produced, target, pct: Math.round((produced / target) * 1000) / 10 };
}
