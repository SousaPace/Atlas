import { isShipStep } from "@/domain/load/snapshot";
import { routeStages } from "./route-stages";
import { displayLoadCode, cleanScannedText, parseScannedCode } from "@/domain/ids";
import type { LoadEventPayloads, LoadEventType } from "@/domain/events";
import { displayStatus, type DisplayStatus } from "@/domain/load/status";
import { zonedTimeToUtc } from "@/domain/shifts";
import type { PrismaClient, Prisma } from "@/generated/prisma/client";
import { readLoadSnapshot } from "@/infrastructure/db/load-repository";

/**
 * Read models for the admin screens. Pure reads: nothing here mutates state.
 * "Live" loads = not DEPLETED/CLOSED and not out of the plant.
 */
/** BR-45: loads in the trash exist only on the Basurero screen and their own page. */
const NOT_TRASHED: Prisma.LoadWhereInput = { trashedAt: null };

const LIVE: Prisma.LoadWhereInput = {
  ...NOT_TRASHED,
  workflowState: { notIn: ["DEPLETED", "CLOSED"] },
  inventoryState: { not: "OUT" },
};

type Row = {
  code: string;
  revision: number;
  partNumber: string;
  shopOrder: string;
  quantity: number;
  location: string;
  status: DisplayStatus;
  updatedAt: string;
};

const loadRowSelect = {
  id: true,
  code: true,
  revision: true,
  quantity: true,
  workflowState: true,
  qualityState: true,
  inventoryState: true,
  shipmentState: true,
  currentStepId: true,
  updatedAt: true,
  product: { select: { partNumber: true } },
  shopOrder: { select: { number: true } },
  currentStep: { select: { processCodeSnapshot: true, processNameSnapshot: true } },
  holds: { where: { releasedAt: null }, select: { id: true } },
  discrepancies: { where: { status: "PENDING" }, select: { id: true } },
} satisfies Prisma.LoadSelect;

type LoadRowData = Prisma.LoadGetPayload<{ select: typeof loadRowSelect }>;

const STAGE_LABEL: Record<string, string> = {
  PRODUCTION: "Producción",
  PRE_WAREHOUSE: "Por entrar a almacén",
  WAREHOUSE: "Almacén",
  OUT: "Fuera de planta",
};

function toRow(l: LoadRowData): Row {
  const status = displayStatus({
    workflowState: l.workflowState,
    qualityState: l.qualityState,
    inventoryState: l.inventoryState,
    openHolds: l.holds,
    pendingDiscrepancy: l.discrepancies[0] ?? null,
  });
  return {
    code: l.code,
    revision: l.revision,
    partNumber: l.product.partNumber,
    shopOrder: l.shopOrder.number,
    quantity: l.quantity,
    location: l.currentStep
      ? `${l.currentStep.processCodeSnapshot} ${l.currentStep.processNameSnapshot}`
      : STAGE_LABEL[l.inventoryState],
    status,
    updatedAt: l.updatedAt.toISOString(),
  };
}

export type LoadRow = Row;

// ───────────────────────── Dashboard ─────────────────────────

export type Dashboard = {
  /** value only covers priced pieces; unpricedPieces are NOT counted as $0 (D9). */
  stages: {
    stage: string;
    label: string;
    loads: number;
    pieces: number;
    value: number;
    unpricedPieces: number;
  }[];
  activeInProduction: number;
  onHold: LoadRow[];
  blocked: LoadRow[];
  rework: LoadRow[];
  nearWarehouse: LoadRow[];
  /** BR-55: the Cycle Counter reported them NOT where Atlas expected; admin must relocate them. */
  misplaced: (LoadRow & { expected: string; reported: string; reportedAt: string })[];
  losses: { todayPieces: number; weekPieces: number; weekValue: number; weekUnpriced: number };
  recent: ActivityItem[];
};

export type ActivityItem = {
  id: string;
  at: string;
  type: LoadEventType;
  loadCode: string;
  actor: string;
  payload: unknown;
};

/** Start of the plant day for "today" figures. */
function startOfPlantDay(now: Date, timeZone: string): Date {
  const [y, m, d] = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  })
    .format(now)
    .split("-")
    .map(Number);
  return zonedTimeToUtc(y, m, d, 0, 0, timeZone);
}

export async function getDashboard(
  db: PrismaClient,
  now = new Date(),
  timeZone = "America/Mexico_City",
): Promise<Dashboard> {
  const stageRows = await db.$queryRaw<
    { stage: string; loads: bigint; pieces: bigint; value: string; unpriced: bigint }[]
  >`
    SELECT l.inventory_state::text AS stage, count(*) AS loads, coalesce(sum(l.quantity), 0) AS pieces,
           coalesce(sum(l.quantity * product_price_at(p.id, ${now})), 0)::text AS value,
           -- D9: pieces whose PN has no price are NOT valued at 0; they are reported apart.
           coalesce(sum(l.quantity) FILTER (WHERE product_price_at(p.id, ${now}) IS NULL), 0) AS unpriced
      FROM load l JOIN product p ON p.id = l.product_id
     WHERE l.workflow_state NOT IN ('DEPLETED', 'CLOSED') AND l.inventory_state <> 'OUT'
       AND l.trashed_at IS NULL
     GROUP BY l.inventory_state`;
  const stages = ["PRODUCTION", "PRE_WAREHOUSE", "WAREHOUSE"].map((stage) => {
    const r = stageRows.find((x) => x.stage === stage);
    return {
      stage,
      label: STAGE_LABEL[stage],
      loads: Number(r?.loads ?? 0),
      pieces: Number(r?.pieces ?? 0),
      value: Number(r?.value ?? 0),
      unpricedPieces: Number(r?.unpriced ?? 0),
    };
  });

  /** `take` undefined = every row: the screen paginates those lists itself. */
  const list = (where: Prisma.LoadWhereInput, take: number | undefined = 50) =>
    db.load
      .findMany({
        where: { AND: [LIVE, where] },
        select: loadRowSelect,
        orderBy: { updatedAt: "desc" },
        take,
      })
      .then((r) => r.map(toRow));

  const [onHold, blocked, rework, preWarehouse, atLastStep] = await Promise.all([
    list({ holds: { some: { releasedAt: null } } }),
    list({ discrepancies: { some: { status: "PENDING" } } }),
    list({ qualityState: "REWORK" }),
    // Both halves of "Próximas a almacén" come whole (the dashboard pages them 20 at a time).
    list({ inventoryState: "PRE_WAREHOUSE" }, undefined),
    // Loads at the last step of their frozen route (nothing PENDING after the current step).
    db.$queryRaw<{ id: string }[]>`
      SELECT l.id FROM load l JOIN load_route_step cs ON cs.id = l.current_step_id
       WHERE l.workflow_state NOT IN ('DEPLETED','CLOSED') AND l.inventory_state = 'PRODUCTION'
         AND l.trashed_at IS NULL
         AND NOT EXISTS (SELECT 1 FROM load_route_step s WHERE s.load_id = l.id AND s.position > cs.position AND s.status = 'PENDING'
                           AND s.process_code_snapshot <> '42SH000')`.then((ids) =>
      list({ id: { in: ids.map((x) => x.id) } }, undefined),
    ),
  ]);

  const reports = await db.misplacementReport.findMany({
    where: { resolvedAt: null, load: { trashedAt: null } },
    orderBy: { reportedAt: "asc" },
  });
  const misplacedLoads = await db.load.findMany({
    where: { AND: [LIVE, { id: { in: reports.map((r) => r.loadId) } }] },
    select: loadRowSelect,
  });
  const misplaced = reports.flatMap((r) => {
    const l = misplacedLoads.find((x) => x.id === r.loadId);
    const row = l ? toRow(l) : null;
    return row
      ? [
          {
            ...row,
            expected: r.expectedLabel,
            reported: r.reportedLabel,
            reportedAt: r.reportedAt.toISOString(),
          },
        ]
      : [];
  });

  const today = startOfPlantDay(now, timeZone);
  const weekAgo = new Date(now.getTime() - 7 * 24 * 3600_000);
  const [lossRow] = await db.$queryRaw<
    { today: bigint; week: bigint; week_value: string; week_unpriced: bigint }[]
  >`
    SELECT coalesce(sum(CASE WHEN e.occurred_at >= ${today} THEN -(e.payload->>'delta')::int END), 0) AS today,
           coalesce(sum(-(e.payload->>'delta')::int), 0) AS week,
           coalesce(sum(-(e.payload->>'delta')::int * product_price_at(p.id, e.occurred_at)), 0)::text AS week_value,
           coalesce(sum(-(e.payload->>'delta')::int) FILTER (WHERE product_price_at(p.id, e.occurred_at) IS NULL), 0) AS week_unpriced
      FROM load_event e JOIN load l ON l.id = e.load_id JOIN product p ON p.id = l.product_id
     WHERE e.type = 'QUANTITY_ADJUSTED' AND e.payload->>'cause' = 'DECREASE_BY_CC' AND e.occurred_at >= ${weekAgo}`;

  return {
    stages,
    activeInProduction: stages[0].loads,
    onHold,
    blocked,
    rework,
    nearWarehouse: [...atLastStep, ...preWarehouse],
    misplaced,
    losses: {
      todayPieces: Number(lossRow.today),
      weekPieces: Number(lossRow.week),
      weekValue: Number(lossRow.week_value),
      weekUnpriced: Number(lossRow.week_unpriced),
    },
    recent: await getRecentActivity(db, 25),
  };
}

export async function getRecentActivity(db: PrismaClient, take: number): Promise<ActivityItem[]> {
  return activity(db, {}, "desc", take);
}

/** Activity of [from, to), oldest first (activity export). `truncated` when `max` was reached. */
export async function getActivityBetween(db: PrismaClient, from: Date, to: Date, max: number) {
  const items = await activity(db, { occurredAt: { gte: from, lt: to } }, "asc", max + 1);
  return { items: items.slice(0, max), truncated: items.length > max };
}

async function activity(
  db: PrismaClient,
  where: Prisma.LoadEventWhereInput,
  order: "asc" | "desc",
  take: number,
): Promise<ActivityItem[]> {
  const events = await db.loadEvent.findMany({
    where: { AND: [where, { load: NOT_TRASHED }] },
    orderBy: { id: order },
    take,
    select: {
      id: true,
      occurredAt: true,
      type: true,
      payload: true,
      actorId: true,
      load: { select: { code: true } },
    },
  });
  const names = await userNames(
    db,
    events.map((e) => e.actorId),
  );
  return events.map((e) => ({
    id: e.id.toString(),
    at: e.occurredAt.toISOString(),
    type: e.type as LoadEventType,
    loadCode: e.load.code,
    actor: names.get(e.actorId) ?? "—",
    payload: e.payload,
  }));
}

async function userNames(db: PrismaClient, ids: (string | null)[]) {
  const unique = [...new Set(ids.filter((x): x is string => !!x))];
  const users = await db.user.findMany({
    where: { id: { in: unique } },
    select: { id: true, displayName: true },
  });
  return new Map(users.map((u) => [u.id, u.displayName]));
}

// ───────────────────────── Global search ─────────────────────────

/**
 * Finds loads by Load ID (also scanner input like "load-000002-m1"), Shop Order or Part Number.
 * An exact load code match is returned first.
 */
export async function searchLoads(
  db: PrismaClient,
  rawQuery: string,
): Promise<{ exact: string | null; rows: LoadRow[] }> {
  const code = parseScannedCode(rawQuery);
  const q = cleanScannedText(rawQuery); // PN / SO scanned with a US-layout scanner
  if (!q) return { exact: null, rows: [] };
  const exact = code
    ? await db.load.findFirst({ where: { code, ...NOT_TRASHED }, select: { code: true } })
    : null;
  const rows = await db.load.findMany({
    where: {
      ...NOT_TRASHED,
      OR: [
        ...(code ? [{ code }] : []),
        { code: { contains: q, mode: "insensitive" } },
        { shopOrder: { number: { contains: q, mode: "insensitive" } } },
        { product: { partNumber: { contains: q, mode: "insensitive" } } },
      ],
    },
    select: loadRowSelect,
    orderBy: { code: "desc" },
    take: 100,
  });
  return { exact: exact?.code ?? null, rows: rows.map(toRow) };
}

// ───────────────────────── Inventory ─────────────────────────

export type InventoryFilter = {
  stage?: string;
  partNumber?: string;
  process?: string;
  includeClosed?: boolean;
};

/** `limit` keeps the screen light; exports pass a higher one and say if it was reached. */
export async function getInventory(db: PrismaClient, f: InventoryFilter, limit = 1000) {
  const where: Prisma.LoadWhereInput = {
    AND: [
      f.includeClosed ? NOT_TRASHED : LIVE,
      f.stage ? { inventoryState: f.stage as Prisma.EnumInventoryStateFilter["equals"] } : {},
      f.partNumber ? { product: { partNumber: f.partNumber } } : {},
      f.process ? { currentStep: { processCodeSnapshot: f.process } } : {},
    ],
  };
  const loads = await db.load.findMany({
    where,
    select: loadRowSelect,
    orderBy: { code: "asc" },
    take: limit,
  });
  const rows = loads.map(toRow);
  const sumBy = (key: (r: LoadRow) => string) => {
    const m = new Map<string, { loads: number; pieces: number }>();
    for (const r of rows) {
      const k = key(r);
      const cur = m.get(k) ?? { loads: 0, pieces: 0 };
      m.set(k, { loads: cur.loads + 1, pieces: cur.pieces + r.quantity });
    }
    return [...m.entries()]
      .map(([k, v]) => ({ key: k, ...v }))
      .sort((a, b) => a.key.localeCompare(b.key));
  };
  const [products, processes] = await Promise.all([
    db.product.findMany({ select: { partNumber: true }, orderBy: { partNumber: "asc" } }),
    db.process.findMany({ select: { code: true, name: true }, orderBy: { code: "asc" } }),
  ]);
  return {
    rows,
    truncated: loads.length === limit,
    totals: { loads: rows.length, pieces: rows.reduce((a, r) => a + r.quantity, 0) },
    byPartNumber: sumBy((r) => r.partNumber),
    byLocation: sumBy((r) => r.location),
    options: { partNumbers: products.map((p) => p.partNumber), processes },
  };
}

// ───────────────────────── Load detail ─────────────────────────

export type TimelineItem = {
  id: string;
  version: number;
  at: string;
  type: LoadEventType;
  actor: string;
  actorRole: string | null;
  payload: unknown;
};

export async function getLoadDetail(db: PrismaClient, rawCode: string) {
  const code = parseScannedCode(rawCode);
  if (!code) return null;
  const load = await db.load.findUnique({
    where: { code },
    include: {
      product: true,
      shopOrder: true,
      routeVersion: { select: { version: true } },
      steps: {
        orderBy: { position: "asc" },
        include: { seals: { orderBy: { createdAt: "asc" } } },
      },
      holds: { orderBy: { createdAt: "asc" } },
      discrepancies: { orderBy: { requestedAt: "asc" } },
      rcvReviews: { orderBy: { createdAt: "asc" } },
      parentLinks: {
        include: { parent: { select: { code: true } } },
        orderBy: { createdAt: "asc" },
      },
      childLinks: { include: { child: { select: { code: true } } }, orderBy: { createdAt: "asc" } },
      events: { orderBy: { id: "asc" } },
      reworks: {
        orderBy: { requestedAt: "asc" },
        include: { parentLoad: { select: { code: true } } },
      },
      reworkChildren: {
        orderBy: { requestedAt: "asc" },
        include: { load: { select: { code: true } } },
      },
      scraps: { orderBy: { createdAt: "asc" } },
      shipmentItems: { include: { shipment: true, returns: { select: { quantity: true } } } },
      returnedAs: {
        include: {
          originalLoad: { select: { code: true } },
          shipmentItem: { include: { shipment: true } },
        },
      },
    },
  });
  if (!load) return null;
  const snapshot = await readLoadSnapshot(db, load.id);
  const stages = await routeStages(db, load);

  const ids = [
    load.createdById,
    ...load.events.map((e) => e.actorId),
    ...load.steps.flatMap((s) => s.seals.map((x) => x.userId)),
    ...load.holds.flatMap((h) => [h.createdById, h.releasedById]),
    ...load.discrepancies.flatMap((d) => [d.requestedById, d.resolvedById]),
    ...load.rcvReviews.map((r) => r.userId),
    ...load.reworks.map((r) => r.requestedById),
    ...load.reworkChildren.map((r) => r.requestedById),
    ...load.scraps.map((x) => x.userId),
  ];
  const users = await db.user.findMany({
    where: { id: { in: [...new Set(ids.filter((x): x is string => !!x))] } },
    select: { id: true, displayName: true, role: true },
  });
  const byId = new Map(users.map((u) => [u.id, u]));
  const name = (id: string | null) => (id ? (byId.get(id)?.displayName ?? "—") : null);
  const iso = (d: Date | null) => (d ? d.toISOString() : null);

  return {
    code: load.code,
    displayCode: displayLoadCode(load.code, load.revision),
    version: load.version,
    partNumber: load.product.partNumber,
    description: load.product.description,
    shopOrder: load.shopOrder.number,
    quantity: load.quantity,
    status: displayStatus(snapshot),
    states: {
      workflow: load.workflowState,
      quality: load.qualityState,
      inventory: load.inventoryState,
      shipment: load.shipmentState,
    },
    routeVersion: load.routeVersion.version,
    createdAt: load.createdAt.toISOString(),
    createdBy: name(load.createdById),
    stages,
    steps: load.steps.map((s) => ({
      id: s.id,
      position: s.position,
      label: `${s.processCodeSnapshot} ${s.processNameSnapshot}`,
      processCode: s.processCodeSnapshot,
      processName: s.processNameSnapshot,
      /** BR-55: someone confirmed the load was physically at this step. */
      locationConfirmedAt: iso(s.locationConfirmedAt),
      kind: s.kind,
      isShip: isShipStep({ processCode: s.processCodeSnapshot }),
      status: s.status,
      isCurrent: s.id === load.currentStepId,
      requiresQualitySeal: s.requiresQualitySeal,
      targetMinutes: s.targetMinutesSnapshot,
      arrivedAt: iso(s.arrivedAt),
      completedAt: iso(s.completedAt),
      seals: s.seals.map((x) => ({
        type: x.type,
        by: name(x.userId),
        at: x.createdAt.toISOString(),
        quantity: x.quantity,
      })),
    })),
    holds: load.holds.map((h) => ({
      id: h.id,
      reason: h.reason,
      comment: h.comment,
      location: h.locationSnapshot,
      by: name(h.createdById),
      at: h.createdAt.toISOString(),
      releasedBy: name(h.releasedById),
      releasedAt: iso(h.releasedAt),
      releaseComment: h.releaseComment,
    })),
    discrepancies: load.discrepancies.map((d) => ({
      id: d.id,
      previousQty: d.previousQty,
      proposedQty: d.proposedQty,
      reason: d.reason,
      status: d.status,
      by: name(d.requestedById),
      at: d.requestedAt.toISOString(),
      resolvedBy: name(d.resolvedById),
      resolvedAt: iso(d.resolvedAt),
      note: d.resolutionNote,
    })),
    rcv: load.rcvReviews.map((r) => ({
      decision: r.decision,
      reason: r.reason,
      comment: r.comment,
      by: name(r.userId),
      at: r.createdAt.toISOString(),
    })),
    reworks: [
      ...load.reworks.map((w) => ({
        id: w.id,
        kind: w.parentLoad ? ("CHILD" as const) : ("FULL" as const),
        otherCode: w.parentLoad?.code ?? null,
        quantity: w.quantity,
        reason: w.reason,
        status: w.status,
        by: name(w.requestedById),
        administrative: w.administrative,
        at: w.requestedAt.toISOString(),
        completedAt: iso(w.completedAt),
      })),
      ...load.reworkChildren.map((w) => ({
        id: w.id,
        kind: "SPLIT_OUT" as const,
        otherCode: w.load.code,
        quantity: w.quantity,
        reason: w.reason,
        status: w.status,
        by: name(w.requestedById),
        administrative: w.administrative,
        at: w.requestedAt.toISOString(),
        completedAt: iso(w.completedAt),
      })),
    ],
    scraps: load.scraps.map((x) => ({
      quantity: x.quantity,
      reason: x.reason,
      location: x.location,
      fromHold: !!x.holdId,
      by: name(x.userId),
      at: x.createdAt.toISOString(),
    })),
    shipments: load.shipmentItems.map((i) => ({
      shipmentId: i.shipmentId,
      number: i.shipment.number,
      status: i.shipment.status,
      quantity: i.quantity,
      value: i.valueSnapshot ? Number(i.valueSnapshot) : null,
      shippedAt: iso(i.shipment.shippedAt),
      returned: i.returns.reduce((a, x) => a + x.quantity, 0),
    })),
    returnInfo: load.returnedAs
      ? {
          originalCode: load.returnedAs.originalLoad.code,
          shipmentNumber: load.returnedAs.shipmentItem.shipment.number,
          reason: load.returnedAs.reason,
          notes: load.returnedAs.notes,
          resolution: load.returnedAs.resolution,
          resolutionNote: load.returnedAs.resolutionNote,
        }
      : null,
    lineage: {
      parents: load.parentLinks.map((l) => ({
        code: l.parent.code,
        quantity: l.quantity,
        kind: l.kind,
        at: l.createdAt.toISOString(),
      })),
      children: load.childLinks.map((l) => ({
        code: l.child.code,
        quantity: l.quantity,
        kind: l.kind,
        at: l.createdAt.toISOString(),
      })),
    },
    timeline: load.events.map<TimelineItem>((e) => ({
      id: e.id.toString(),
      version: e.loadVersion,
      at: e.occurredAt.toISOString(),
      type: e.type as LoadEventType,
      actor: name(e.actorId) ?? "—",
      actorRole: byId.get(e.actorId)?.role ?? null,
      payload: e.payload,
    })),
  };
}

export type LoadDetail = NonNullable<Awaited<ReturnType<typeof getLoadDetail>>>;
export type { LoadEventPayloads };
