import { stepLabel, currentStep, type LoadSnapshot } from "./snapshot";

/** Visual status shown everywhere (always with text + icon, never color alone). */
export type DisplayStatus =
  "OK" | "HOLD" | "REWORK" | "WAITING" | "COMPLETED" | "BLOCKED" | "CLOSED" | "DEPLETED";

/** Minimal fields needed to derive the visual status (a full snapshot also satisfies it). */
export type StatusInput = Pick<
  LoadSnapshot,
  "workflowState" | "qualityState" | "inventoryState"
> & {
  openHolds: readonly unknown[];
  pendingDiscrepancy: unknown;
};

export function displayStatus(s: StatusInput): DisplayStatus {
  if (s.workflowState === "DEPLETED") return "DEPLETED";
  if (s.workflowState === "CLOSED" || s.inventoryState === "OUT") return "CLOSED";
  if (s.openHolds.length > 0) return "HOLD";
  if (s.pendingDiscrepancy) return "BLOCKED";
  if (s.qualityState === "REWORK") return "REWORK";
  if (s.inventoryState === "WAREHOUSE") return "COMPLETED";
  if (s.workflowState === "WAITING" || s.inventoryState === "PRE_WAREHOUSE") return "WAITING";
  return "OK";
}

export type Requirement =
  | { kind: "RELEASE_HOLD" }
  | { kind: "RESOLVE_DISCREPANCY" }
  | { kind: "CYCLE_SEAL"; step: string }
  | { kind: "QUALITY_SEAL"; step: string }
  | { kind: "MOVE"; to: string }
  | { kind: "RCV" }
  | { kind: "WAREHOUSE_ENTRY" }
  | { kind: "NONE" };

/** What the load needs next to keep flowing. Drives the main action on the floor screen. */
export function nextRequirement(s: LoadSnapshot): Requirement {
  if (s.workflowState === "DEPLETED") return { kind: "NONE" };
  if (s.workflowState === "CLOSED" || s.inventoryState === "OUT") return { kind: "NONE" };
  if (s.openHolds.length > 0) return { kind: "RELEASE_HOLD" };
  if (s.pendingDiscrepancy) return { kind: "RESOLVE_DISCREPANCY" };
  const st = currentStep(s);
  if (s.inventoryState === "PRODUCTION" && st) {
    if (!st.seals.CYCLE) return { kind: "CYCLE_SEAL", step: stepLabel(st) };
    if (st.requiresQualitySeal && !st.seals.QUALITY)
      return { kind: "QUALITY_SEAL", step: stepLabel(st) };
    const next = s.steps.find((x) => x.position > st.position && x.status === "PENDING");
    return { kind: "MOVE", to: next ? stepLabel(next) : "Pre-almacén" };
  }
  if (s.inventoryState === "PRE_WAREHOUSE")
    return s.rcvApproved ? { kind: "WAREHOUSE_ENTRY" } : { kind: "RCV" };
  return { kind: "NONE" };
}
