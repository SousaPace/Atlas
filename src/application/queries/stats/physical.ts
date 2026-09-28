import { buildReconciliation } from "@/application/inventory";
import { linesOfLocation, summarize, type Line } from "@/domain/inventory/reconcile";
import type { PrismaClient } from "@/generated/prisma/client";
import { round2, type StatsScope } from "./scope";

/**
 * Monthly physical inventory results (BR-15/29/30). Only CLOSED campaigns count: their
 * reconciliation is final. A campaign belongs to the period of its cut-off (counting start).
 * System quantities and prices come from the cut-off snapshot, so values are historical.
 */
export async function getPhysicalStats(db: PrismaClient, s: StatsScope) {
  const campaigns = await db.inventoryCampaign.findMany({
    where: { status: "CLOSED", countingStartedAt: { gte: s.from, lt: s.to } },
    orderBy: { countingStartedAt: "asc" },
  });

  const all: Line[] = [];
  const perCampaign = [];
  const locAgg = new Map<string, { code: string; name: string; lines: Line[] }>();
  for (const c of campaigns) {
    const rec = await buildReconciliation(db, c.id);
    let lines = rec.lines;
    if (s.filters.pn) lines = lines.filter((l) => l.partNumber?.toUpperCase() === s.filters.pn);
    const locations = s.campaignLocationCode
      ? rec.locations.filter((l) => l.code === s.campaignLocationCode)
      : rec.locations;
    if (s.campaignLocationCode) {
      const ids = new Set(locations.map((l) => l.campaignLocationId));
      lines = lines.filter((l) => l.locationIds.some((id) => ids.has(id)));
    }
    for (const l of locations) {
      const g = locAgg.get(l.code) ?? { code: l.code, name: l.name, lines: [] };
      g.lines.push(...linesOfLocation(lines, l.campaignLocationId));
      locAgg.set(l.code, g);
    }
    all.push(...lines);
    perCampaign.push({
      id: c.id,
      name: c.name,
      cutoff: c.countingStartedAt!.toISOString(),
      closedAt: c.closedAt?.toISOString() ?? null,
      ...metrics(lines),
    });
  }
  return {
    campaigns: perCampaign,
    total: campaigns.length ? metrics(all) : null,
    byLocation: [...locAgg.values()]
      .map((g) => ({ code: g.code, name: g.name, ...metrics(g.lines) }))
      .sort((a, b) => (a.accuracy ?? 101) - (b.accuracy ?? 101)),
  };
}

function metrics(lines: Line[]) {
  const sum = summarize(lines);
  const decided = lines.filter((l) => l.diff !== null);
  return {
    ...sum,
    /** Lines with less physical than system (shortage) or not found at all (not counted). */
    missingLines: sum.shortage + sum.notCounted,
    missingPieces: decided.reduce((a, l) => a + Math.min(0, l.diff!), 0) * -1,
    /** Lines with more physical than system, or physical material ATLAS does not know. */
    surplusLines: sum.overage + sum.unregistered,
    surplusPieces: decided.reduce((a, l) => a + Math.max(0, l.diff!), 0),
    netDiffValue: round2(sum.netDiffValue),
  };
}
export type PhysicalStats = Awaited<ReturnType<typeof getPhysicalStats>>;
