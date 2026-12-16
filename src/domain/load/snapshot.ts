import type {
  InventoryState,
  QualityState,
  Role,
  SealType,
  ShipmentState,
  StepKind,
  StepStatus,
  WorkflowState,
} from "../states";

export type Actor = { userId: string; role: Role; displayName: string };

/** Deterministic inputs the domain needs from the outside world. */
export type Ctx = { now: Date; newId: () => string };

export type SealSnapshot = { userId: string; quantity: number; at: Date };

export type StepClass = "OPERATIONAL" | "SYSTEM" | "REVIEW_REQUIRED";

export type StepSnapshot = {
  targetMinutes?: number | null;
  /** Source routing sequence (informational; may repeat). Order is `position`. */
  routingSeq?: number | null;
  stepClass?: StepClass;
  id: string;
  position: number;
  processId: string;
  processCode: string;
  processName: string;
  requiresQualitySeal: boolean;
  kind: StepKind;
  status: StepStatus;
  arrivedAt: Date | null;
  completedAt: Date | null;
  /** BR-55: someone confirmed the load is physically here; required before counting. */
  locationConfirmedAt?: Date | null;
  seals: Partial<Record<SealType, SealSnapshot>>;
};

/** BR-55: the Cycle Counter reported the load is not where Atlas expected it. */
export type MisplacementSnapshot = {
  id: string;
  expectedStepId: string | null;
  expectedLabel: string;
  reportedStepId: string | null;
  reportedLabel: string;
  reportedById: string;
  reportedAt: Date;
};

export type HoldSnapshot = {
  id: string;
  reason: string;
  comment: string | null;
  location: string;
  createdById: string;
  createdAt: Date;
};

export type DiscrepancySnapshot = {
  id: string;
  previousQty: number;
  proposedQty: number;
  reason: string;
  requestedById: string;
  requestedAt: Date;
};

/** Everything the domain needs to decide a command on one load. */
export type LoadSnapshot = {
  id: string;
  code: string;
  revision: number;
  version: number;
  productId: string;
  partNumber: string;
  shopOrderNumber: string;
  quantity: number;
  workflowState: WorkflowState;
  qualityState: QualityState;
  inventoryState: InventoryState;
  shipmentState: ShipmentState;
  currentStepId: string | null;
  steps: StepSnapshot[]; // ordered by position
  openHolds: HoldSnapshot[];
  pendingDiscrepancy: DiscrepancySnapshot | null;
  /** Rework in progress on this load: completes when its last step completes. */
  activeRework: { id: string; lastStepId: string } | null;
  /** Customer-return load still waiting for Quality's disposition (BR-14). */
  pendingReturn: { id: string; holdId: string } | null;
  /** Times the ticket was printed (0 = next print is the first, otherwise a REPRINT). */
  printCount: number;
  /** Customer-return loads only: the original load's frozen NORMAL route, used as rework reference. */
  referenceRoute: StepSnapshot[] | null;
  /** BR-55: open "not here" report; blocks counting until an admin resolves it. */
  openMisplacement?: MisplacementSnapshot | null;
  /** BR-45: in the trash (null = active). */
  trash: { at: Date; byId: string; reason: string } | null;
  /**
   * BR-45: anything beyond creation and ticket printing (seal, move, quantity change, HOLD, scrap,
   * rework, link, shipment, return, inventory count…). Only loads without activity go to the trash.
   */
  hasActivity: boolean;
};

export function currentStep(s: LoadSnapshot): StepSnapshot | null {
  return s.steps.find((st) => st.id === s.currentStepId) ?? null;
}

/**
 * BR-54 (2026-12-16, owner's decision): 42SH000 SHIP (FINISH) is NOT a production step. The
 * route ends at the last step before it (e.g. the CNC); the load then enters the warehouse as FG
 * and SHIP is fulfilled when its box is scanned onto the truck at the dock.
 */
export const SHIP_PROCESS_CODE = "42SH000";

export function isShipStep(st: Pick<StepSnapshot, "processCode">): boolean {
  return st.processCode === SHIP_PROCESS_CODE;
}

/** SHIP steps still to be fulfilled at the dock. */
export function pendingShipSteps(s: Pick<LoadSnapshot, "steps">): StepSnapshot[] {
  return s.steps.filter((st) => isShipStep(st) && st.status === "PENDING");
}

export function stepLabel(st: Pick<StepSnapshot, "processCode" | "processName">): string {
  // An operation whose description is unknown in the source shows only its code.
  return st.processName ? `${st.processCode} ${st.processName}` : st.processCode;
}
