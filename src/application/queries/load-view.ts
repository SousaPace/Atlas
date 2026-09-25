import { parseScannedCode, displayLoadCode } from "@/domain/ids";
import {
  availableCommands,
  blockedReason,
  canPrintTicket,
  type LoadCommandType,
} from "@/domain/load/commands";
import { can } from "@/domain/permissions";
import { currentStep, stepLabel, type Actor } from "@/domain/load/snapshot";
import {
  displayStatus,
  nextRequirement,
  type DisplayStatus,
  type Requirement,
} from "@/domain/load/status";
import type { PrismaClient } from "@/generated/prisma/client";
import { readLoadSnapshot } from "@/infrastructure/db/load-repository";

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
  steps: {
    position: number;
    label: string;
    status: string;
    kind: string;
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
  rcvApproved: boolean;
  isPendingReturn: boolean;
  inRework: boolean;
  /** Completed NORMAL steps a rework can return to. */
  reworkTargets: { position: number; label: string }[];
  canPrintTicket: boolean;
  printCount: number;
  available: LoadCommandType[];
  /** Why the main requirement cannot be done by this user (null if it can). */
  mainBlockedReason: string | null;
};

const REQUIREMENT_COMMAND: Partial<Record<Requirement["kind"], LoadCommandType>> = {
  CYCLE_SEAL: "CONFIRM_CYCLE",
  QUALITY_SEAL: "SEAL_QUALITY",
  MOVE: "MOVE",
  RCV: "APPROVE_RCV",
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
  const users = await db.user.findMany({
    where: { id: { in: [...userIds] } },
    select: { id: true, displayName: true },
  });
  const name = (id: string) => users.find((u) => u.id === id)?.displayName ?? "—";

  const cur = currentStep(s);
  const next = cur
    ? s.steps.find((x) => x.position > cur.position && x.status === "PENDING")
    : null;
  const requirement = nextRequirement(s);
  const mainCmd = REQUIREMENT_COMMAND[requirement.kind];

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
    nextStepLabel: next ? stepLabel(next) : cur ? "Pre-almacén" : null,
    steps: s.steps.map((st) => ({
      position: st.position,
      label: stepLabel(st),
      status: st.status,
      kind: st.kind,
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
    rcvApproved: s.rcvApproved,
    isPendingReturn: !!s.pendingReturn,
    inRework: !!s.activeRework,
    // Return loads use the original's frozen route as reference (BR-28).
    reworkTargets: (
      s.referenceRoute ?? s.steps.filter((st) => st.kind === "NORMAL" && st.status === "COMPLETED")
    ).map((st) => ({ position: st.position, label: stepLabel(st) })),
    canPrintTicket: can(actor.role, "ticket.print") && canPrintTicket(actor.role, s),
    printCount: s.printCount,
    available: availableCommands(s, actor),
    mainBlockedReason: mainCmd ? blockedReason(s, mainCmd, actor) : null,
  };
}
