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
  seals: Partial<Record<SealType, SealSnapshot>>;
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

export function stepLabel(st: Pick<StepSnapshot, "processCode" | "processName">): string {
  // An operation whose description is unknown in the source shows only its code.
  return st.processName ? `${st.processCode} ${st.processName}` : st.processCode;
}
