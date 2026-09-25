import type { LoadEvent } from "../events";
import type { LoadSnapshot, StepSnapshot } from "./snapshot";

/**
 * Pure reducer: applies one event to a snapshot. Commands emit events; the new state is
 * always derived through here, so events and projection can never disagree.
 */
export function evolve(
  s: LoadSnapshot,
  e: LoadEvent,
  meta: { at: Date; actorId: string },
): LoadSnapshot {
  const updateStep = (id: string, fn: (st: StepSnapshot) => StepSnapshot) =>
    s.steps.map((st) => (st.id === id ? fn(st) : st));

  switch (e.type) {
    case "LOAD_CREATED":
    case "SHOP_ORDER_PN_DIFFERS":
    case "RCV_REJECTED": // the accompanying HOLD_CREATED blocks the load
    case "TICKET_PRINTED":
    case "VALIDATION_CANCELLED":
      return s;

    case "CYCLE_SEALED":
    case "QUALITY_SEALED": {
      const type = e.type === "CYCLE_SEALED" ? "CYCLE" : "QUALITY";
      return {
        ...s,
        steps: updateStep(e.payload.stepId, (st) => ({
          ...st,
          seals: {
            ...st.seals,
            [type]: { userId: meta.actorId, quantity: e.payload.quantity, at: meta.at },
          },
        })),
      };
    }

    case "PROCESS_COMPLETED":
      return {
        ...s,
        workflowState: "WAITING",
        steps: updateStep(e.payload.stepId, (st) => ({
          ...st,
          status: "COMPLETED",
          completedAt: meta.at,
        })),
      };

    case "PROCESS_MOVED":
      return {
        ...s,
        workflowState: "IN_PROCESS",
        currentStepId: e.payload.toStepId,
        steps: updateStep(e.payload.toStepId, (st) => ({
          ...st,
          status: "IN_PROCESS",
          arrivedAt: meta.at,
        })),
      };

    case "QUANTITY_ADJUSTED":
      return {
        ...s,
        quantity: e.payload.to,
        pendingDiscrepancy:
          e.payload.discrepancyId && s.pendingDiscrepancy?.id === e.payload.discrepancyId
            ? null
            : s.pendingDiscrepancy,
      };

    case "QUANTITY_INCREASE_REQUESTED":
      return {
        ...s,
        pendingDiscrepancy: {
          id: e.payload.discrepancyId,
          previousQty: e.payload.from,
          proposedQty: e.payload.proposed,
          reason: e.payload.reason,
          requestedById: meta.actorId,
          requestedAt: meta.at,
        },
      };

    case "QUANTITY_INCREASE_REJECTED":
      return { ...s, pendingDiscrepancy: null };

    case "HOLD_CREATED":
      return {
        ...s,
        qualityState: "HOLD",
        openHolds: [
          ...s.openHolds,
          {
            id: e.payload.holdId,
            reason: e.payload.reason,
            comment: e.payload.comment,
            location: e.payload.location,
            createdById: meta.actorId,
            createdAt: meta.at,
          },
        ],
      };

    case "HOLD_RELEASED": {
      const openHolds = s.openHolds.filter((h) => h.id !== e.payload.holdId);
      return { ...s, openHolds, qualityState: openHolds.length > 0 ? "HOLD" : "OK" };
    }

    case "PRE_WAREHOUSE_ENTERED":
      return {
        ...s,
        workflowState: "ROUTE_COMPLETED",
        inventoryState: "PRE_WAREHOUSE",
        currentStepId: null,
      };

    case "RCV_APPROVED":
      return { ...s, rcvApproved: true };

    case "WAREHOUSE_ENTERED":
      return { ...s, inventoryState: "WAREHOUSE" };

    case "LOAD_DEPLETED":
      return { ...s, workflowState: "DEPLETED" };
  }
}
