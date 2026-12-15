import {
  plantDateOf,
  plantTimeZone,
  shiftInstancesBetween,
  shiftNames,
  type ScheduleSource,
} from "@/domain/shifts";
import {
  bucketKeyOf,
  buckets,
  periodBounds,
  type Bucket,
  type StatsFilters,
} from "@/domain/stats/filters";
import { Prisma, type PrismaClient } from "@/generated/prisma/client";

/**
 * Filters resolved against the database, ready for SQL. Every statistics query takes one of
 * these so KPIs, charts and tables of a view always agree on the same slice.
 */
export type StatsScope = {
  filters: StatsFilters;
  timeZone: string;
  now: Date;
  from: Date;
  /** Exclusive. */
  to: Date;
  buckets: Bucket[];
  /** Shift occurrences of the selected shift name inside the period (null = all shifts). */
  windows: { start: Date; end: Date }[] | null;
  productId: string | null;
  processCode: string | null;
  userId: string | null;
  campaignLocationCode: string | null;
  /**
   * Filter values that matched nothing (shown to the user). Each one empties only the metrics
   * it applies to — never guessed, never silently dropped.
   */
  unknown: string[];
};

export async function resolveStatsScope(
  db: PrismaClient,
  filters: StatsFilters,
  schedule: ScheduleSource,
  now = new Date(),
): Promise<StatsScope> {
  const timeZone = plantTimeZone(schedule);
  const { from, to } = periodBounds(filters, timeZone);
  const unknown: string[] = [];

  let productId: string | null = null;
  if (filters.pn) {
    const p = await db.product.findUnique({ where: { partNumber: filters.pn } });
    if (p) productId = p.id;
    else unknown.push(`Número de parte ${filters.pn}`);
  }
  if (filters.process) {
    const p = await db.process.findUnique({ where: { code: filters.process } });
    if (!p) unknown.push(`Proceso ${filters.process}`);
  }
  let userId: string | null = null;
  if (filters.user) {
    const u = await db.user.findUnique({ where: { username: filters.user } });
    if (u) userId = u.id;
    else unknown.push(`Usuario ${filters.user}`);
  }
  if (filters.location) {
    const l = await db.inventoryLocation.findUnique({ where: { code: filters.location } });
    if (!l) unknown.push(`Localización ${filters.location}`);
  }
  let windows: StatsScope["windows"] = null;
  if (filters.shift) {
    if (!shiftNames(schedule).includes(filters.shift)) unknown.push(`Turno ${filters.shift}`);
    windows = shiftInstancesBetween(from, to, schedule)
      .filter((s) => s.name === filters.shift)
      .map((s) => ({ start: s.start, end: s.end }));
  }

  return {
    filters,
    timeZone,
    now,
    from,
    to,
    buckets: buckets(filters.fromDate, filters.toDate, filters.grain),
    windows,
    productId,
    processCode: filters.process,
    userId,
    campaignLocationCode: filters.location,
    unknown,
  };
}

/** A PN was requested but does not exist: PN-filtered metrics are empty, others unaffected. */
export const pnUnknown = (s: StatsScope) => s.filters.pn !== null && s.productId === null;

// ─── SQL fragments ───

/** `col` inside the period and, when a shift is selected, inside one of its occurrences. */
export function inPeriod(col: Prisma.Sql, s: StatsScope): Prisma.Sql {
  const base = Prisma.sql`${col} >= ${s.from} AND ${col} < ${s.to}`;
  if (!s.windows) return base;
  if (!s.windows.length) return Prisma.sql`FALSE`;
  const starts = s.windows.map((w) => w.start.toISOString());
  const ends = s.windows.map((w) => w.end.toISOString());
  return Prisma.sql`${base} AND EXISTS (
    SELECT 1 FROM unnest(${starts}::text[]::timestamptz[], ${ends}::text[]::timestamptz[]) AS w(s, e)
     WHERE ${col} >= w.s AND ${col} < w.e)`;
}

/**
 * Part-number filter on a load's CURRENT product (a PN correction fixes identification).
 * Every statistic filters its loads through here, so it also leaves out loads in the trash
 * (BR-45): they count nowhere until restored.
 */
export function pnCond(loadAlias: Prisma.Sql, s: StatsScope): Prisma.Sql {
  if (pnUnknown(s)) return Prisma.sql`FALSE`;
  const live = Prisma.sql`${loadAlias}.trashed_at IS NULL`;
  return s.productId
    ? Prisma.sql`${live} AND ${loadAlias}.product_id = ${s.productId}::uuid`
    : live;
}

export function processCond(col: Prisma.Sql, s: StatsScope): Prisma.Sql {
  return s.processCode ? Prisma.sql`${col} = ${s.processCode}` : Prisma.sql`TRUE`;
}

export function userCond(col: Prisma.Sql, s: StatsScope): Prisma.Sql {
  if (s.filters.user && !s.userId) return Prisma.sql`FALSE`;
  return s.userId ? Prisma.sql`${col} = ${s.userId}::uuid` : Prisma.sql`TRUE`;
}

/** Plant-date bucket of an instant, same keys as `buckets()`. */
export function bucketOf(at: Date, s: StatsScope): string {
  return bucketKeyOf(plantDateOf(at, s.timeZone), s.filters.grain);
}

// ─── Quantity history (event replay in SQL) ───

/**
 * Events that SET a load's quantity, and the quantity right after them. Every quantity change
 * in ATLAS is one of these (payload `to`, or `quantity` on creation), so the quantity of a
 * load at any moment is the value of its latest such event.
 */
export const QTY_EVENT_TYPES = [
  "LOAD_CREATED",
  "LOAD_SPLIT_CREATED",
  "RETURN_LOAD_CREATED",
  "QUANTITY_ADJUSTED",
  "SCRAP_RECORDED",
  "REWORK_SPLIT",
  "LOAD_LINKED",
  "SHIPMENT_COMPLETED",
  "LOAD_CONVERTED", // BR-46: base keeps `to`
  "LOAD_CONVERSION_CREATED", // BR-46: variant starts with `quantity`
];

const QTY_EXPR = Prisma.sql`CASE WHEN q.type IN ('LOAD_CREATED', 'LOAD_SPLIT_CREATED', 'RETURN_LOAD_CREATED', 'LOAD_CONVERSION_CREATED')
  THEN (q.payload->>'quantity')::int ELSE (q.payload->>'to')::int END`;

/** Quantity of the load right after event `e` (alias of a load_event row). */
export function qtyAfterEvent(e: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`(SELECT ${QTY_EXPR} FROM load_event q
     WHERE q.load_id = ${e}.load_id AND q.id <= ${e}.id AND q.type = ANY(${QTY_EVENT_TYPES}::text[])
     ORDER BY q.id DESC LIMIT 1)`;
}

/** Quantity of load `l` at instant `at` (null = the load did not exist yet). */
export function qtyAt(l: Prisma.Sql, at: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`(SELECT ${QTY_EXPR} FROM load_event q
     WHERE q.load_id = ${l}.id AND q.occurred_at <= ${at} AND q.type = ANY(${QTY_EVENT_TYPES}::text[])
     ORDER BY q.occurred_at DESC, q.id DESC LIMIT 1)`;
}

/**
 * Stage (and process, while in production) of load `l` at instant `at`, from the events that
 * move it. Loads that left (shipped, emptied, linked away) have quantity 0 at that point.
 */
export function positionAt(l: Prisma.Sql, at: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`(SELECT CASE p.type
        WHEN 'RETURN_LOAD_CREATED' THEN 'PRE_WAREHOUSE'
        WHEN 'PRE_WAREHOUSE_ENTERED' THEN 'PRE_WAREHOUSE'
        WHEN 'WAREHOUSE_ENTERED' THEN 'WAREHOUSE'
        ELSE 'PRODUCTION' END || '|' || coalesce(CASE p.type
        WHEN 'LOAD_CREATED' THEN p.payload->'route'->0->>'processCode'
        WHEN 'PROCESS_MOVED' THEN p.payload->>'toProcessCode'
        WHEN 'REWORK_STARTED' THEN p.payload->'newSteps'->0->>'processCode'
        WHEN 'LOAD_CONVERSION_CREATED' THEN p.payload->>'atProcessCode'
        END, '')
      FROM load_event p
     WHERE p.load_id = ${l}.id AND p.occurred_at <= ${at}
       AND p.type IN ('LOAD_CREATED', 'LOAD_SPLIT_CREATED', 'RETURN_LOAD_CREATED', 'PROCESS_MOVED',
                      'REWORK_STARTED', 'PRE_WAREHOUSE_ENTERED', 'WAREHOUSE_ENTERED',
                      'LOAD_CONVERSION_CREATED')
     ORDER BY p.occurred_at DESC, p.id DESC LIMIT 1)`;
}

// ─── small aggregation helpers ───

export const round1 = (n: number) => Math.round(n * 10) / 10;
export const round2 = (n: number) => Math.round(n * 100) / 100;
export const pct = (num: number, den: number) => (den > 0 ? round1((num / den) * 100) : null);

/**
 * Groups reasons: catalog reasons (BR-39) by id, with their CURRENT label; older free-text
 * reasons by normalized text, keeping the most frequent spelling.
 */
export function groupReasons<T>(
  rows: T[],
  reason: (r: T) => string,
  weight: (r: T) => number,
  catalogId: (r: T) => string | null = () => null,
) {
  const m = new Map<
    string,
    {
      label: string;
      count: number;
      pieces: number;
      catalog: boolean;
      spellings: Map<string, number>;
    }
  >();
  for (const r of rows) {
    const raw = reason(r).trim();
    const id = catalogId(r);
    const k = id ? `id:${id}` : `txt:${raw.toLocaleLowerCase("es").replace(/\s+/g, " ")}`;
    const g = m.get(k) ?? {
      label: raw,
      count: 0,
      pieces: 0,
      catalog: !!id,
      spellings: new Map(),
    };
    g.count += 1;
    g.pieces += weight(r);
    g.spellings.set(raw, (g.spellings.get(raw) ?? 0) + 1);
    m.set(k, g);
  }
  return [...m.values()]
    .map((g) => ({
      label: [...g.spellings.entries()].sort((a, b) => b[1] - a[1])[0][0],
      count: g.count,
      pieces: g.pieces,
      catalog: g.catalog,
    }))
    .sort((a, b) => b.count - a.count || b.pieces - a.pieces);
}
