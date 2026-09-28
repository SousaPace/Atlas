import type { InventoryState } from "../states";

/**
 * Reconciliation of a physical inventory campaign against the ATLAS cut-off snapshot.
 * Pure and deterministic: the same immutable inputs always give the same result, so the
 * historical outcome of a closed campaign can be recomputed at any time.
 *
 * Nothing here changes ATLAS quantities (BR-15): it only classifies.
 */

export type RLocation = {
  campaignLocationId: string;
  code: string;
  name: string;
  processCodes: string[];
  inventoryStates: InventoryState[];
};

export type RSnapshot = {
  loadId: string;
  code: string;
  partNumber: string;
  quantity: number;
  loadVersion: number;
  processCode: string | null;
  inventoryState: InventoryState;
  /** null = no price configured at the cut-off (value unknown, never 0). */
  unitPrice: number | null;
};

export type RCount = {
  id: string;
  campaignLocationId: string;
  loadId: string | null;
  scannedCode: string;
  loadCode: string | null;
  partNumber: string | null;
  countedQty: number;
  systemQtyAtCount: number | null;
  loadVersionAtCount: number | null;
  countedById: string;
  countedAt: Date;
  voided: boolean;
  /** For captures of loads NOT in the snapshot. */
  outsideSnapshot?: "CREATED_AFTER_CUTOFF" | "INACTIVE" | "UNKNOWN";
};

export type RResolution = {
  lineKey: string;
  campaignLocationId: string;
  validCountId: string | null;
  physicalQty: number;
  note: string;
  resolvedById: string;
  resolvedAt: Date;
};

export type Flag =
  | "DUPLICATE_SAME_LOCATION" // counted twice in one location: possible double count
  | "DUPLICATE_OTHER_LOCATION" // counted in 2+ locations: possible location error
  | "WRONG_LOCATION" // counted outside the locations where ATLAS expects it
  | "MOVED_DURING_COUNT" // the load changed between cut-off and its count
  | "CREATED_AFTER_CUTOFF"
  | "INACTIVE_IN_ATLAS" // closed / empty / shipped in ATLAS but physically found
  | "UNKNOWN_CODE"; // no such load in ATLAS

export type LineStatus =
  "MATCH" | "SHORTAGE" | "OVERAGE" | "NOT_COUNTED" | "UNREGISTERED" | "PENDING";

export type Line = {
  key: string;
  loadId: string | null;
  code: string;
  partNumber: string | null;
  systemQty: number | null;
  counts: RCount[]; // active (non-voided) captures
  flags: Flag[];
  expectedLocationIds: string[];
  countedLocationIds: string[];
  locationIds: string[];
  countedQty: number | null; // consolidated physical quantity (null = not decided)
  diff: number | null;
  valueDiff: number | null;
  status: LineStatus;
  resolution: RResolution | null;
  /** Needs an auditor decision before the location can be validated. */
  needsReview: boolean;
  reviewed: boolean;
};

function expectedFor(s: RSnapshot, locations: RLocation[]): string[] {
  return locations
    .filter(
      (l) =>
        (s.processCode !== null && l.processCodes.includes(s.processCode)) ||
        l.inventoryStates.includes(s.inventoryState),
    )
    .map((l) => l.campaignLocationId);
}

function latest(resolutions: RResolution[], key: string): RResolution | null {
  const mine = resolutions.filter((r) => r.lineKey === key);
  return mine.sort((a, b) => b.resolvedAt.getTime() - a.resolvedAt.getTime())[0] ?? null;
}

function statusFromDiff(diff: number): LineStatus {
  return diff === 0 ? "MATCH" : diff < 0 ? "SHORTAGE" : "OVERAGE";
}

export function reconcile(input: {
  locations: RLocation[];
  snapshot: RSnapshot[];
  counts: RCount[];
  resolutions: RResolution[];
}): Line[] {
  const active = input.counts.filter((c) => !c.voided);
  const lines: Line[] = [];
  const snapIds = new Set(input.snapshot.map((s) => s.loadId));

  for (const s of input.snapshot) {
    const counts = active.filter((c) => c.loadId === s.loadId);
    const expected = expectedFor(s, input.locations);
    const countedLocs = [...new Set(counts.map((c) => c.campaignLocationId))];
    const flags: Flag[] = [];
    if (countedLocs.length > 1) flags.push("DUPLICATE_OTHER_LOCATION");
    if (countedLocs.some((l) => counts.filter((c) => c.campaignLocationId === l).length > 1)) {
      flags.push("DUPLICATE_SAME_LOCATION");
    }
    if (expected.length > 0 && countedLocs.some((l) => !expected.includes(l)))
      flags.push("WRONG_LOCATION");
    if (
      counts.some((c) => c.loadVersionAtCount !== null && c.loadVersionAtCount !== s.loadVersion)
    ) {
      flags.push("MOVED_DURING_COUNT");
    }

    const key = `load:${s.loadId}`;
    const resolution = latest(input.resolutions, key);
    const lastCountAt = Math.max(0, ...counts.map((c) => c.countedAt.getTime()));
    const reviewed = !!resolution && resolution.resolvedAt.getTime() >= lastCountAt;
    const duplicated =
      flags.includes("DUPLICATE_OTHER_LOCATION") || flags.includes("DUPLICATE_SAME_LOCATION");

    let countedQty: number | null;
    let status: LineStatus;
    if (reviewed) {
      countedQty = resolution!.physicalQty;
      status = statusFromDiff(countedQty - s.quantity);
    } else if (counts.length === 0) {
      countedQty = null;
      status = "NOT_COUNTED";
    } else if (duplicated) {
      countedQty = null; // never summed automatically: the auditor picks the valid capture
      status = "PENDING";
    } else {
      countedQty = counts[0].countedQty;
      status = statusFromDiff(countedQty - s.quantity);
    }
    const diff =
      status === "NOT_COUNTED" ? -s.quantity : countedQty === null ? null : countedQty - s.quantity;
    lines.push({
      key,
      loadId: s.loadId,
      code: s.code,
      partNumber: s.partNumber,
      systemQty: s.quantity,
      counts,
      flags,
      expectedLocationIds: expected,
      countedLocationIds: countedLocs,
      locationIds: [...new Set([...expected, ...countedLocs])],
      countedQty,
      diff,
      valueDiff:
        diff === null || s.unitPrice === null ? null : Math.round(diff * s.unitPrice * 100) / 100,
      status,
      resolution,
      needsReview: status !== "MATCH" || flags.length > 0,
      reviewed,
    });
  }

  // Captures that do not match any active load at cut-off: each capture is its own line.
  for (const c of active.filter((x) => !x.loadId || !snapIds.has(x.loadId))) {
    const key = `count:${c.id}`;
    const resolution = latest(input.resolutions, key);
    const reviewed = !!resolution && resolution.resolvedAt.getTime() >= c.countedAt.getTime();
    const flag: Flag =
      c.outsideSnapshot === "CREATED_AFTER_CUTOFF"
        ? "CREATED_AFTER_CUTOFF"
        : c.outsideSnapshot === "INACTIVE"
          ? "INACTIVE_IN_ATLAS"
          : "UNKNOWN_CODE";
    lines.push({
      key,
      loadId: c.loadId,
      code: c.loadCode ?? c.scannedCode,
      partNumber: c.partNumber,
      systemQty: null,
      counts: [c],
      flags: [flag],
      expectedLocationIds: [],
      countedLocationIds: [c.campaignLocationId],
      locationIds: [c.campaignLocationId],
      countedQty: reviewed ? resolution!.physicalQty : c.countedQty,
      diff: reviewed ? resolution!.physicalQty : c.countedQty,
      valueDiff: null,
      status: "UNREGISTERED",
      resolution,
      needsReview: true,
      reviewed,
    });
  }
  return lines.sort((a, b) => a.code.localeCompare(b.code));
}

export type LocationSummary = {
  lines: number;
  match: number;
  shortage: number;
  overage: number;
  notCounted: number;
  unregistered: number;
  pending: number;
  duplicates: number;
  wrongLocation: number;
  toReview: number;
  /** Share of ATLAS lines whose physical count matches the cut-off (0..100). */
  accuracy: number | null;
  absDiffPieces: number;
  netDiffPieces: number;
  netDiffValue: number;
  /** Lines with a difference whose value is unknown (no price): netDiffValue is incomplete. */
  unpricedDiffLines: number;
};

export function summarize(lines: Line[]): LocationSummary {
  const registered = lines.filter((l) => l.systemQty !== null);
  const count = (f: (l: Line) => boolean) => lines.filter(f).length;
  const decided = lines.filter((l) => l.diff !== null);
  return {
    lines: lines.length,
    match: count((l) => l.status === "MATCH"),
    shortage: count((l) => l.status === "SHORTAGE"),
    overage: count((l) => l.status === "OVERAGE"),
    notCounted: count((l) => l.status === "NOT_COUNTED"),
    unregistered: count((l) => l.status === "UNREGISTERED"),
    pending: count((l) => l.status === "PENDING"),
    duplicates: count(
      (l) =>
        l.flags.includes("DUPLICATE_SAME_LOCATION") || l.flags.includes("DUPLICATE_OTHER_LOCATION"),
    ),
    wrongLocation: count((l) => l.flags.includes("WRONG_LOCATION")),
    toReview: count((l) => l.needsReview && !l.reviewed),
    accuracy: registered.length
      ? Math.round(
          (registered.filter((l) => l.status === "MATCH").length / registered.length) * 1000,
        ) / 10
      : null,
    absDiffPieces: decided.reduce((a, l) => a + Math.abs(l.diff!), 0),
    netDiffPieces: decided.reduce((a, l) => a + l.diff!, 0),
    netDiffValue: Math.round(decided.reduce((a, l) => a + (l.valueDiff ?? 0), 0) * 100) / 100,
    unpricedDiffLines: decided.filter((l) => l.diff !== 0 && l.valueDiff === null).length,
  };
}

export function linesOfLocation(lines: Line[], campaignLocationId: string): Line[] {
  return lines.filter((l) => l.locationIds.includes(campaignLocationId));
}
