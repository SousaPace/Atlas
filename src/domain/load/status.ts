import { locationToConfirm } from "./commands";
import { stepLabel, currentStep, type LoadSnapshot } from "./snapshot";
import { purgeDateOf } from "./trash";

/** Visual status shown everywhere (always with text + icon, never color alone). */
export type DisplayStatus =
  | "OK"
  | "HOLD"
  | "REWORK"
  | "WAITING"
  | "COMPLETED"
  | "BLOCKED"
  | "CLOSED"
  | "DEPLETED"
  | "TRASHED";

/** Minimal fields needed to derive the visual status (a full snapshot also satisfies it). */
export type StatusInput = Pick<
  LoadSnapshot,
  "workflowState" | "qualityState" | "inventoryState"
> & {
  openHolds: readonly unknown[];
  pendingDiscrepancy: unknown;
  /** BR-45 (absent = not in the trash; lists never show trashed loads). */
  trash?: unknown;
};

export function displayStatus(s: StatusInput): DisplayStatus {
  if (s.trash) return "TRASHED";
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
  | { kind: "MISPLACED"; expected: string; reported: string }
  /** BR-55: the Cycle Counter confirms the load is at `step` (moving it there when `moves`). */
  | { kind: "CONFIRM_LOCATION"; step: string; moves: boolean }
  | { kind: "CYCLE_SEAL"; step: string }
  | { kind: "WAREHOUSE_ENTRY" }
  | { kind: "TRASHED"; purgeAt: string }
  | { kind: "NONE" };

/** What the load needs next to keep flowing. Drives the main action on the floor screen. */
export function nextRequirement(s: LoadSnapshot): Requirement {
  if (s.trash) return { kind: "TRASHED", purgeAt: purgeDateOf(s.trash.at).toISOString() };
  if (s.workflowState === "DEPLETED") return { kind: "NONE" };
  if (s.workflowState === "CLOSED" || s.inventoryState === "OUT") return { kind: "NONE" };
  if (s.openHolds.length > 0) return { kind: "RELEASE_HOLD" };
  if (s.pendingDiscrepancy) return { kind: "RESOLVE_DISCREPANCY" };
  if (s.openMisplacement) {
    return {
      kind: "MISPLACED",
      expected: s.openMisplacement.expectedLabel,
      reported: s.openMisplacement.reportedLabel,
    };
  }
  const st = currentStep(s);
  if (s.inventoryState === "PRODUCTION" && st) {
    // BR-55: before counting, the Cycle Counter confirms where the load is.
    const loc = locationToConfirm(s);
    if (loc) return { kind: "CONFIRM_LOCATION", step: stepLabel(loc.step), moves: loc.moves };
    if (!st.seals.CYCLE) return { kind: "CYCLE_SEAL", step: stepLabel(st) };
  }
  if (s.inventoryState === "PRE_WAREHOUSE") return { kind: "WAREHOUSE_ENTRY" }; // BR-44: no digital RCV before the warehouse
  return { kind: "NONE" };
}
