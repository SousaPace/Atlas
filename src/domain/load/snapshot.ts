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

export type StepSnapshot = {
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
  rcvApproved: boolean;
};

export function currentStep(s: LoadSnapshot): StepSnapshot | null {
  return s.steps.find((st) => st.id === s.currentStepId) ?? null;
}

export function stepLabel(st: Pick<StepSnapshot, "processCode" | "processName">): string {
  return `${st.processCode} ${st.processName}`;
}
