import { nextRequirement, type Requirement } from "@/domain/load/status";
import { PERMISSIONS, type Action } from "@/domain/permissions";
import type { Role } from "@/domain/states";
import { Prisma, type PrismaClient } from "@/generated/prisma/client";
import { readLoadSnapshot } from "@/infrastructure/db/load-repository";
import { inPeriod, pct, pnCond, pnUnknown, processCond, userCond, type StatsScope } from "./scope";

/** Which permission clears each pending requirement (roles come from the permission matrix). */
const REQUIREMENT_ACTION: Record<Exclude<Requirement["kind"], "NONE">, Action> = {
  CYCLE_SEAL: "cycle.confirm",
  QUALITY_SEAL: "quality.seal",
  MOVE: "load.move",
  RCV: "rcv.approve",
  WAREHOUSE_ENTRY: "warehouse.enter",
  RELEASE_HOLD: "hold.release",
  RESOLVE_DISCREPANCY: "quantity.resolveIncrease",
};

export const REQUIREMENT_LABELS: Record<Exclude<Requirement["kind"], "NONE">, string> = {
  CYCLE_SEAL: "Validación Cycle Counter",
  QUALITY_SEAL: "Sello de Calidad",
  MOVE: "Mover (montacargas)",
  RCV: "Revisión RCV",
  WAREHOUSE_ENTRY: "Entrada a almacén",
  RELEASE_HOLD: "Liberar HOLD",
  RESOLVE_DISCREPANCY: "Aprobar/rechazar aumento",
};

/** Event types grouped into activity columns. */
const ACTIVITY = {
  created: ["LOAD_CREATED"],
  cycleSeals: ["CYCLE_SEALED"],
  qualitySeals: ["QUALITY_SEALED"],
  moves: ["PROCESS_MOVED", "PRE_WAREHOUSE_ENTERED"],
  rcv: ["RCV_APPROVED", "RCV_REJECTED"],
  warehouse: ["WAREHOUSE_ENTERED"],
  holds: ["HOLD_CREATED"],
  quantity: ["QUANTITY_ADJUSTED", "QUANTITY_INCREASE_REQUESTED"],
  scrap: ["SCRAP_RECORDED"],
} as const;
type ActivityKey = keyof typeof ACTIVITY;

export async function getUserStats(db: PrismaClient, s: StatsScope) {
  // Process filter: only events tied to a route step of that process.
  const procEvent = s.processCode
    ? Prisma.sql`EXISTS (SELECT 1 FROM load_route_step st WHERE st.id = e.route_step_id
                          AND st.process_code_snapshot = ${s.processCode})`
    : Prisma.sql`TRUE`;
  const events = await db.$queryRaw<
    {
      username: string;
      display_name: string;
      role: Role;
      event_role: Role;
      legacy: boolean;
      type: string;
      n: bigint;
    }[]
  >`
    SELECT u.username, u.display_name, u.role::text AS role,
           coalesce(e.actor_role, u.role)::text AS event_role, e.actor_role IS NULL AS legacy,
           e.type, count(*) AS n
      FROM load_event e
      JOIN load l ON l.id = e.load_id
      JOIN app_user u ON u.id = e.actor_id
     WHERE ${inPeriod(Prisma.sql`e.occurred_at`, s)} AND ${pnCond(Prisma.sql`l`, s)}
       AND ${userCond(Prisma.sql`e.actor_id`, s)} AND ${procEvent}
     GROUP BY 1, 2, 3, 4, 5, 6`;
  const counts = s.processCode
    ? []
    : await db.$queryRaw<{ username: string; display_name: string; role: Role; n: bigint }[]>`
    SELECT u.username, u.display_name, u.role::text AS role, count(*) AS n
      FROM inventory_count c
      JOIN app_user u ON u.id = c.counted_by_id
      LEFT JOIN load l ON l.id = c.load_id
     WHERE ${inPeriod(Prisma.sql`c.counted_at`, s)} AND ${userCond(Prisma.sql`c.counted_by_id`, s)}
       AND ${s.filters.pn ? pnCond(Prisma.sql`l`, s) : Prisma.sql`TRUE`}
     GROUP BY 1, 2, 3`;

  type UserRow = {
    username: string;
    name: string;
    role: Role;
    total: number;
    inventoryCounts: number;
  } & Record<ActivityKey, number>;
  const users = new Map<string, UserRow>();
  const get = (username: string, name: string, role: Role) => {
    const u = users.get(username) ?? {
      username,
      name,
      role,
      total: 0,
      inventoryCounts: 0,
      ...(Object.fromEntries(Object.keys(ACTIVITY).map((k) => [k, 0])) as Record<
        ActivityKey,
        number
      >),
    };
    users.set(username, u);
    return u;
  };
  for (const e of events) {
    const u = get(e.username, e.display_name, e.role);
    const n = Number(e.n);
    u.total += n;
    for (const [k, types] of Object.entries(ACTIVITY) as [ActivityKey, readonly string[]][])
      if (types.includes(e.type)) u[k] += n;
  }
  for (const c of counts) get(c.username, c.display_name, c.role).inventoryCounts += Number(c.n);

  // Validations (seals and RCV decisions) by the role the actor HAD at that moment (BR-37).
  // Events recorded before the role was stored fall back to the current role (counted apart).
  const byRole = new Map<
    Role,
    {
      role: Role;
      cycleSeals: number;
      qualitySeals: number;
      rcv: number;
      users: Set<string>;
      legacy: number;
    }
  >();
  for (const e of events) {
    const kind = ACTIVITY.cycleSeals.includes(e.type as never)
      ? "cycleSeals"
      : ACTIVITY.qualitySeals.includes(e.type as never)
        ? "qualitySeals"
        : ACTIVITY.rcv.includes(e.type as never)
          ? "rcv"
          : null;
    if (!kind) continue;
    const g = byRole.get(e.event_role) ?? {
      role: e.event_role,
      cycleSeals: 0,
      qualitySeals: 0,
      rcv: 0,
      users: new Set<string>(),
      legacy: 0,
    };
    g[kind] += Number(e.n);
    g.users.add(e.username);
    if (e.legacy) g.legacy += Number(e.n);
    byRole.set(e.event_role, g);
  }

  return {
    users: [...users.values()].sort(
      (a, b) => b.total + b.inventoryCounts - (a.total + a.inventoryCounts),
    ),
    byRole: [...byRole.values()].map((g) => ({ ...g, users: g.users.size })),
    compliance: await compliance(db, s),
    pending: await pendingByRole(db, s),
  };
}

/**
 * Required validations fulfilled — provisional formula, BUSINESS RULE REQUIRED BR-35:
 * for every route step the material REACHED in the period (skipped steps excluded), the
 * required seals are CC (+ Quality when the step requires it); fulfilled = seals given so far.
 * Material can never advance without them, so the gap is exactly the validations still pending.
 */
export async function compliance(db: PrismaClient, s: StatsScope) {
  const rows = await db.$queryRaw<{ code: string; name: string; required: bigint; done: bigint }[]>`
    SELECT t.code, min(t.name) AS name, sum(t.required) AS required, sum(t.done) AS done
      FROM (SELECT st.process_code_snapshot AS code, st.process_name_snapshot AS name,
                   1 + st.requires_quality_seal::int AS required,
                   (SELECT count(*) FROM seal se WHERE se.route_step_id = st.id) AS done
              FROM load_route_step st
              JOIN load l ON l.id = st.load_id
             WHERE st.status <> 'SKIPPED' AND st.arrived_at IS NOT NULL
               AND ${inPeriod(Prisma.sql`st.arrived_at`, s)} AND ${pnCond(Prisma.sql`l`, s)}
               AND ${processCond(Prisma.sql`st.process_code_snapshot`, s)}) t
     GROUP BY t.code
     ORDER BY t.code`;
  const byProcess = rows.map((r) => ({
    code: r.code,
    name: r.name,
    required: Number(r.required),
    done: Number(r.done),
    pct: pct(Number(r.done), Number(r.required)),
  }));
  const required = byProcess.reduce((a, r) => a + r.required, 0);
  const done = byProcess.reduce((a, r) => a + r.done, 0);
  return { required, done, pending: required - done, pct: pct(done, required), byProcess };
}

/** Actions waiting right now, by the role that can clear them (permission matrix). */
export async function pendingByRole(db: PrismaClient, s: StatsScope) {
  if (pnUnknown(s)) return [];
  const live = await db.load.findMany({
    where: {
      workflowState: { notIn: ["DEPLETED", "CLOSED"] },
      inventoryState: { not: "OUT" },
      ...(s.productId ? { productId: s.productId } : {}),
      ...(s.processCode ? { currentStep: { processCodeSnapshot: s.processCode } } : {}),
    },
    select: { id: true },
  });
  const kinds = new Map<Exclude<Requirement["kind"], "NONE">, number>();
  for (let i = 0; i < live.length; i += 20) {
    const snaps = await Promise.all(live.slice(i, i + 20).map((l) => readLoadSnapshot(db, l.id)));
    for (const snap of snaps) {
      const r = nextRequirement(snap);
      if (r.kind !== "NONE") kinds.set(r.kind, (kinds.get(r.kind) ?? 0) + 1);
    }
  }
  return [...kinds.entries()].map(([kind, loads]) => ({
    kind,
    label: REQUIREMENT_LABELS[kind],
    roles: [...PERMISSIONS[REQUIREMENT_ACTION[kind]]] as Role[],
    loads,
  }));
}
export type UserStats = Awaited<ReturnType<typeof getUserStats>>;
