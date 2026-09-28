import type { PrismaClient } from "@/generated/prisma/client";
import type { CatalogReason } from "@/ui/load-actions";

/** Active catalog reasons for the floor (BR-39), in the configured order. */
export async function activeReasons(db: PrismaClient): Promise<CatalogReason[]> {
  return db.reason.findMany({
    where: { active: true },
    orderBy: [{ category: "asc" }, { sortOrder: "asc" }, { label: "asc" }],
    select: { id: true, category: true, label: true },
  });
}

/** Configuration screen data. Prices are resolved at `now` (current and next scheduled). */
export async function getProductsConfig(db: PrismaClient, now: Date) {
  const products = await db.product.findMany({
    orderBy: { partNumber: "asc" },
    include: {
      prices: { orderBy: [{ effectiveFrom: "desc" }, { createdAt: "desc" }] },
      routeVersions: {
        orderBy: { version: "desc" },
        include: { steps: { orderBy: { sequence: "asc" }, include: { process: true } } },
      },
      _count: {
        select: { loads: { where: { workflowState: { notIn: ["DEPLETED", "CLOSED"] } } } },
      },
    },
  });
  return products.map((p) => {
    const active = p.prices.filter((x) => x.status === "ACTIVE");
    const current = active.find((x) => x.effectiveFrom <= now) ?? null;
    return {
      id: p.id,
      partNumber: p.partNumber,
      description: p.description,
      active: p.active,
      liveLoads: p._count.loads,
      currentPrice: current ? current.unitPrice.toString() : null,
      nextPrice:
        active
          .filter((x) => x.effectiveFrom > now)
          .sort((a, b) => a.effectiveFrom.getTime() - b.effectiveFrom.getTime())
          .map((x) => ({
            price: x.unitPrice.toString(),
            from: x.effectiveFrom.toISOString(),
          }))[0] ?? null,
      prices: p.prices.map((x) => ({
        id: x.id,
        unitPrice: x.unitPrice.toString(),
        effectiveFrom: x.effectiveFrom.toISOString(),
        status: x.status,
        reason: x.reason,
        state:
          x.status !== "ACTIVE"
            ? x.status
            : x.id === current?.id
              ? "EN VIGOR"
              : x.effectiveFrom > now
                ? "PROGRAMADO"
                : "HISTÓRICO",
      })),
      routes: p.routeVersions.map((r) => ({
        version: r.version,
        isCurrent: r.isCurrent,
        createdAt: r.createdAt.toISOString(),
        codes: r.steps.map((s) => s.process.code),
        steps: r.steps.map((s) => ({
          order: s.sequence,
          code: s.process.code,
          routingSeq: s.routingSeq,
          requiresQualitySeal: s.requiresQualitySeal,
          stepClass: s.stepClass,
        })),
      })),
      dataReviewStatus: p.dataReviewStatus,
      dataReviewNotes: p.dataReviewNotes,
    };
  });
}
export type ProductConfig = Awaited<ReturnType<typeof getProductsConfig>>[number];

export async function getProcessesConfig(db: PrismaClient) {
  const processes = await db.process.findMany({
    orderBy: { code: "asc" },
    include: {
      routeSteps: {
        where: { routeVersion: { isCurrent: true } },
        select: { routeVersion: { select: { product: { select: { partNumber: true } } } } },
      },
    },
  });
  return processes.map((p) => ({
    id: p.id,
    code: p.code,
    name: p.name,
    department: p.department,
    targetMinutes: p.targetMinutes,
    active: p.active,
    dataReviewStatus: p.dataReviewStatus,
    dataReviewNotes: p.dataReviewNotes,
    inCurrentRoutes: [...new Set(p.routeSteps.map((s) => s.routeVersion.product.partNumber))],
  }));
}

export async function getTargetsConfig(db: PrismaClient) {
  const rows = await db.productionTarget.findMany({
    orderBy: [{ effectiveFrom: "desc" }, { createdAt: "desc" }],
    include: {
      product: { select: { partNumber: true } },
      process: { select: { code: true, name: true } },
    },
  });
  return rows.map((t) => ({
    id: t.id,
    period: t.period,
    partNumber: t.product?.partNumber ?? null,
    shiftName: t.shiftName,
    process: t.process ? `${t.process.code} ${t.process.name}` : null,
    quantity: t.quantity,
    effectiveFrom: t.effectiveFrom.toISOString().slice(0, 10),
    createdAt: t.createdAt.toISOString(),
  }));
}

export async function getUsersConfig(db: PrismaClient, now: Date) {
  const users = await db.user.findMany({
    orderBy: [{ active: "desc" }, { displayName: "asc" }],
    include: {
      sessions: { where: { revokedAt: null, expiresAt: { gt: now } }, select: { id: true } },
    },
  });
  return users.map((u) => ({
    id: u.id,
    username: u.username,
    displayName: u.displayName,
    role: u.role,
    active: u.active,
    openSessions: u.sessions.length,
  }));
}

export async function getReasonsConfig(db: PrismaClient) {
  return db.reason.findMany({
    orderBy: [{ category: "asc" }, { sortOrder: "asc" }, { label: "asc" }],
  });
}

export async function getShiftVersions(db: PrismaClient) {
  const rows = await db.shiftScheduleVersion.findMany({ orderBy: { effectiveFrom: "desc" } });
  return rows.map((v) => ({
    id: v.id,
    effectiveFrom: v.effectiveFrom.toISOString().slice(0, 10),
    timeZone: v.timeZone,
    shifts: v.shifts as { weekday: number; name: string; start: string; end: string }[],
    note: v.note,
    status: v.status,
  }));
}

/** Latest configuration changes (every one is audited). */
export async function getConfigAudit(db: PrismaClient, entityTypes: string[], take = 30) {
  const rows = await db.auditLog.findMany({
    where: { entityType: { in: entityTypes } },
    orderBy: { id: "desc" },
    take,
  });
  const users = await db.user.findMany({
    where: { id: { in: rows.map((r) => r.actorId).filter((x): x is string => !!x) } },
    select: { id: true, username: true },
  });
  const name = new Map(users.map((u) => [u.id, u.username]));
  return rows.map((r) => ({
    id: r.id.toString(),
    at: r.createdAt.toISOString(),
    action: r.action,
    actor: r.actorId ? (name.get(r.actorId) ?? "—") : "—",
    metadata: r.metadata as Record<string, unknown> | null,
    before: r.before,
    after: r.after,
  }));
}
