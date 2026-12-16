import { parseScannedCode, displayLoadCode } from "@/domain/ids";
import {
  availableCommands,
  blockedReason,
  canPrintTicket,
  type LoadCommandType,
} from "@/domain/load/commands";
import { can } from "@/domain/permissions";
import { currentStep, isShipStep, stepLabel, type Actor } from "@/domain/load/snapshot";
import { routeStages, type RouteStages } from "./route-stages";
import {
  displayStatus,
  nextRequirement,
  type DisplayStatus,
  type Requirement,
} from "@/domain/load/status";
import type { PrismaClient } from "@/generated/prisma/client";
import { readLoadSnapshot } from "@/infrastructure/db/load-repository";
import {
  conversionOptions,
  machiningProcessIds,
  type ConversionOption,
} from "@/application/load-conversion";
import { assertConvertible } from "@/domain/load/multi";

/** Serializable view of a load for the floor screen. Dates as ISO strings. */
export type LoadView = {
  id: string;
  code: string;
  displayCode: string;
  version: number;
  partNumber: string;
  shopOrderNumber: string;
  quantity: number;
  status: DisplayStatus;
  requirement: Requirement;
  workflowState: string;
  inventoryState: string;
  currentStep: { label: string; requiresQualitySeal: boolean; cycleDone: boolean } | null;
  nextStepLabel: string | null;
  /** BR-54: "Entrada a almacén" step and the dock scan that fulfils SHIP. */
  stages: RouteStages;
  steps: {
    position: number;
    label: string;
    status: string;
    kind: string;
    /** BR-54: 42SH000 SHIP, fulfilled at the dock (never a production step). */
    isShip: boolean;
    requiresQualitySeal: boolean;
    cycle: { by: string; at: string; quantity: number } | null;
    quality: { by: string; at: string } | null;
  }[];
  openHolds: {
    id: string;
    reason: string;
    comment: string | null;
    location: string;
    by: string;
    at: string;
  }[];
  pendingDiscrepancy: {
    id: string;
    previousQty: number;
    proposedQty: number;
    reason: string;
    by: string;
    at: string;
  } | null;
  isPendingReturn: boolean;
  inRework: boolean;
  /** Completed NORMAL steps a rework can return to. */
  reworkTargets: { position: number; label: string }[];
  /** BR-55: route steps the Cycle Counter can say the load really is at ("no está aquí"). */
  locationOptions: { position: number; label: string }[];
  /** BR-55: ADMIN/SUPERADMIN may place the load at one of these (null = end of route). */
  relocateTargets: { position: number | null; label: string }[];
  /** BR-55: open "not here" report. */
  misplacement: { expected: string; reported: string; by: string; at: string } | null;
  canPrintTicket: boolean;
  printCount: number;
  available: LoadCommandType[];
  /** Why the main requirement cannot be done by this user (null if it can). */
  mainBlockedReason: string | null;
  /**
   * BR-46: -M# variants this user can convert the load into right now (at its machining step,
   * CC validation pending). Empty when the part has no variants or the load is elsewhere.
   */
  conversionOptions: ConversionOption[];
  /**
   * Genealogy: loads this one turned into or gave pieces to (`to`), and where it came from
   * (`from`). Answers "what happened to this load / why does it show 0".
   */
  lineage: LineageItem[];
  /** BR-47: where its warehouse boxes are, by place ("G12", "AD21"). */
  warehouseBoxes: { place: string; boxes: number; pieces: number }[];
};

export type LineageItem = {
  direction: "to" | "from";
  kind: "MERGE" | "SPLIT" | "RETURN" | "CONVERSION";
  code: string;
  partNumber: string;
  /** Pieces that flowed between the two loads. */
  quantity: number;
  at: string;
  /** The other load now. */
  now: { quantity: number; where: string; closed: boolean };
};

const REQUIREMENT_COMMAND: Partial<Record<Requirement["kind"], LoadCommandType>> = {
  CONFIRM_LOCATION: "CONFIRM_LOCATION",
  CYCLE_SEAL: "CONFIRM_CYCLE",
  WAREHOUSE_ENTRY: "ENTER_WAREHOUSE",
  RELEASE_HOLD: "RELEASE_HOLD",
  RESOLVE_DISCREPANCY: "RESOLVE_INCREASE",
};

export async function getLoadView(
  db: PrismaClient,
  rawCode: string,
  actor: Pick<Actor, "role">,
): Promise<LoadView | null> {
  const code = parseScannedCode(rawCode);
  if (!code) return null;
  const row = await db.load.findUnique({ where: { code }, select: { id: true } });
  if (!row) return null;
  const s = await readLoadSnapshot(db, row.id);

  const userIds = new Set<string>();
  s.steps.forEach((st) => Object.values(st.seals).forEach((x) => x && userIds.add(x.userId)));
  s.openHolds.forEach((h) => userIds.add(h.createdById));
  if (s.pendingDiscrepancy) userIds.add(s.pendingDiscrepancy.requestedById);
  if (s.openMisplacement) userIds.add(s.openMisplacement.reportedById);
  const users = await db.user.findMany({
    where: { id: { in: [...userIds] } },
    select: { id: true, displayName: true },
  });
  const name = (id: string) => users.find((u) => u.id === id)?.displayName ?? "—";

  const cur = currentStep(s);
  const next = cur
    ? s.steps.find((x) => x.position > cur.position && x.status === "PENDING" && !isShipStep(x))
    : null;
  const stages = await routeStages(db, s);
  const requirement = nextRequirement(s);
  const mainCmd = REQUIREMENT_COMMAND[requirement.kind];

  let conversion: ConversionOption[] = [];
  if (can(actor.role, "load.convert")) {
    const machining = await machiningProcessIds(db);
    let convertible = true;
    try {
      assertConvertible(s, (id) => machining.has(id));
    } catch {
      convertible = false;
    }
    if (convertible) conversion = await conversionOptions(db, s.partNumber);
  }

  const links = await db.loadLineage.findMany({
    where: { OR: [{ parentLoadId: s.id }, { childLoadId: s.id }] },
    orderBy: { createdAt: "asc" },
    include: {
      parent: { include: { product: true, currentStep: true } },
      child: { include: { product: true, currentStep: true } },
    },
  });
  const lineage: LineageItem[] = links.map((l) => {
    const other = l.parentLoadId === s.id ? l.child : l.parent;
    const closed =
      other.workflowState === "CLOSED" ||
      other.workflowState === "DEPLETED" ||
      other.inventoryState === "OUT";
    const where =
      other.inventoryState === "PRODUCTION" && other.currentStep
        ? stepLabel({
            processCode: other.currentStep.processCodeSnapshot,
            processName: other.currentStep.processNameSnapshot,
          })
        : ((
            {
              PRE_WAREHOUSE: "Por entrar a almacén",
              WAREHOUSE: "Almacén",
              OUT: "Embarcada",
            } as const
          )[other.inventoryState as "PRE_WAREHOUSE" | "WAREHOUSE" | "OUT"] ?? other.inventoryState);
    return {
      direction: l.parentLoadId === s.id ? "to" : "from",
      kind: l.kind,
      code: other.code,
      partNumber: other.product.partNumber,
      quantity: l.quantity,
      at: l.createdAt.toISOString(),
      now: { quantity: other.quantity, where, closed },
    };
  });

  const boxRows = await db.warehouseBox.findMany({
    where: { loadId: s.id, removedAt: null },
    select: { rack: true, side: true, position: true, pieces: true },
    orderBy: [{ side: "asc" }, { position: "asc" }],
  });
  const byPlace = new Map<string, { place: string; boxes: number; pieces: number }>();
  for (const b of boxRows) {
    const place = b.position === null ? b.side : `${b.side}${b.position}`;
    const cur = byPlace.get(place) ?? { place, boxes: 0, pieces: 0 };
    byPlace.set(place, { place, boxes: cur.boxes + 1, pieces: cur.pieces + (b.pieces ?? 0) });
  }

  return {
    id: s.id,
    code: s.code,
    displayCode: displayLoadCode(s.code, s.revision),
    version: s.version,
    partNumber: s.partNumber,
    shopOrderNumber: s.shopOrderNumber,
    quantity: s.quantity,
    status: displayStatus(s),
    requirement,
    workflowState: s.workflowState,
    inventoryState: s.inventoryState,
    currentStep: cur
      ? {
          label: stepLabel(cur),
          requiresQualitySeal: cur.requiresQualitySeal,
          cycleDone: !!cur.seals.CYCLE,
        }
      : null,
    nextStepLabel: next ? stepLabel(next) : cur ? "Almacén" : null,
    stages,
    steps: s.steps.map((st) => ({
      position: st.position,
      label: stepLabel(st),
      status: st.status,
      kind: st.kind,
      isShip: isShipStep(st),
      requiresQualitySeal: st.requiresQualitySeal,
      cycle: st.seals.CYCLE
        ? {
            by: name(st.seals.CYCLE.userId),
            at: st.seals.CYCLE.at.toISOString(),
            quantity: st.seals.CYCLE.quantity,
          }
        : null,
      quality: st.seals.QUALITY
        ? { by: name(st.seals.QUALITY.userId), at: st.seals.QUALITY.at.toISOString() }
        : null,
    })),
    openHolds: s.openHolds.map((h) => ({
      id: h.id,
      reason: h.reason,
      comment: h.comment,
      location: h.location,
      by: name(h.createdById),
      at: h.createdAt.toISOString(),
    })),
    pendingDiscrepancy: s.pendingDiscrepancy
      ? {
          id: s.pendingDiscrepancy.id,
          previousQty: s.pendingDiscrepancy.previousQty,
          proposedQty: s.pendingDiscrepancy.proposedQty,
          reason: s.pendingDiscrepancy.reason,
          by: name(s.pendingDiscrepancy.requestedById),
          at: s.pendingDiscrepancy.requestedAt.toISOString(),
        }
      : null,
    isPendingReturn: !!s.pendingReturn,
    inRework: !!s.activeRework,
    // Return loads use the original's frozen route as reference (BR-28).
    locationOptions: s.steps
      .filter((st) => !isShipStep(st) && st.status !== "SKIPPED")
      .map((st) => ({ position: st.position, label: stepLabel(st) })),
    relocateTargets:
      can(actor.role, "load.relocate") &&
      s.inventoryState === "PRODUCTION" &&
      !s.trash &&
      s.workflowState !== "CLOSED" &&
      s.workflowState !== "DEPLETED"
        ? [
            ...s.steps
              .filter(
                (st) =>
                  !isShipStep(st) &&
                  (st.status === "PENDING" || st.status === "IN_PROCESS") &&
                  st.position >= (cur?.position ?? 0),
              )
              .map((st) => ({ position: st.position as number | null, label: stepLabel(st) })),
            { position: null, label: "Fin de ruta (por entrar a almacén)" },
          ]
        : [],
    misplacement: s.openMisplacement
      ? {
          expected: s.openMisplacement.expectedLabel,
          reported: s.openMisplacement.reportedLabel,
          by: name(s.openMisplacement.reportedById),
          at: s.openMisplacement.reportedAt.toISOString(),
        }
      : null,
    reworkTargets: (
      s.referenceRoute ?? s.steps.filter((st) => st.kind === "NORMAL" && st.status === "COMPLETED")
    ).map((st) => ({ position: st.position, label: stepLabel(st) })),
    canPrintTicket: !s.trash && can(actor.role, "ticket.print") && canPrintTicket(actor.role, s),
    printCount: s.printCount,
    available: availableCommands(s, actor),
    mainBlockedReason: mainCmd ? blockedReason(s, mainCmd, actor) : null,
    conversionOptions: conversion,
    lineage,
    warehouseBoxes: [...byPlace.values()],
  };
}
