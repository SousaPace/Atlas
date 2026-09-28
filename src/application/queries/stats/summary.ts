import type { ScheduleSource } from "@/domain/shifts";
import type { PrismaClient } from "@/generated/prisma/client";
import { currentInventory } from "./inventory";
import { lossRows } from "./losses";
import { getPhysicalStats } from "./physical";
import { loadTargets, producedRows, productionAgainstTarget } from "./production";
import { holdStats } from "./quality";
import { round2, type StatsScope } from "./scope";
import { getShipmentStats } from "./shipments";
import { compliance } from "./users";

/**
 * Executive summary shown above every tab. Built from the same functions as the tabs, so a
 * headline number always equals the detail below it.
 */
export async function getStatsSummary(db: PrismaClient, s: StatsScope, schedule: ScheduleSource) {
  const [produced, targets, inventory, losses, holds, shipments, physical, validations] =
    await Promise.all([
      producedRows(db, s),
      loadTargets(db),
      currentInventory(db, s),
      lossRows(db, s),
      holdStats(db, s),
      getShipmentStats(db, s),
      getPhysicalStats(db, s),
      compliance(db, s),
    ]);
  const { target } = productionAgainstTarget(s, produced, targets, schedule);
  return {
    production: { pieces: produced.reduce((a, r) => a + r.qty, 0), target },
    inventory: inventory.totals,
    losses: {
      countPieces: losses.filter((r) => r.kind === "COUNT").reduce((a, r) => a + r.pieces, 0),
      scrapPieces: losses.filter((r) => r.kind === "SCRAP").reduce((a, r) => a + r.pieces, 0),
      value: round2(losses.reduce((a, r) => a + r.pieces * (r.unitPrice ?? 0), 0)),
      unpricedPieces: losses.filter((r) => r.unitPrice === null).reduce((a, r) => a + r.pieces, 0),
    },
    holds: { active: holds.active.length, created: holds.created },
    shipments: { pieces: shipments.totals.pieces, value: shipments.totals.value },
    physical: physical.total
      ? { accuracy: physical.total.accuracy, campaigns: physical.campaigns.length }
      : null,
    validations: { pct: validations.pct, pending: validations.pending },
  };
}
export type StatsSummary = Awaited<ReturnType<typeof getStatsSummary>>;
