import { NON_ACTIVITY_EVENTS, type LoadEvent } from "../events";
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
  const next = apply(s, e, meta);
  return next.hasActivity || NON_ACTIVITY_EVENTS.has(e.type)
    ? next
    : { ...next, hasActivity: true };
}

function apply(s: LoadSnapshot, e: LoadEvent, meta: { at: Date; actorId: string }): LoadSnapshot {
  const updateStep = (id: string, fn: (st: StepSnapshot) => StepSnapshot) =>
    s.steps.map((st) => (st.id === id ? fn(st) : st));

  switch (e.type) {
    case "LOAD_CREATED":
    case "LOAD_SPLIT_CREATED": // child state is built by the split itself
    case "RETURN_LOAD_CREATED": // return-load state is built by its creation
    case "RETURN_RECEIVED": // informative on the original load
    case "RETURN_DISPOSITIONED": // the accompanying HOLD_RELEASED/SCRAP events change state
    case "SHOP_ORDER_PN_DIFFERS":
    // Legacy (BR-44): RCV is no longer a digital step; old events stay in history untouched.
    case "RCV_APPROVED":
    case "RCV_REJECTED":
    case "VALIDATION_CANCELLED":
      return s;

    case "LOAD_CONVERTED":
      return {
        ...s,
        quantity: e.payload.to,
        workflowState: e.payload.to === 0 ? "CLOSED" : s.workflowState,
      };
    case "LOAD_CONVERSION_CREATED": // the variant's state is built by the conversion itself
      return s;

    case "LOAD_TRASHED":
      return { ...s, trash: { at: meta.at, byId: meta.actorId, reason: e.payload.reason } };
    case "LOAD_RESTORED":
      return { ...s, trash: null };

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
      // BR-55: moves are recorded by the Cycle Counter confirming the load is at the next step.
      return {
        ...s,
        workflowState: "IN_PROCESS",
        currentStepId: e.payload.toStepId,
        steps: updateStep(e.payload.toStepId, (st) => ({
          ...st,
          status: "IN_PROCESS",
          arrivedAt: meta.at,
          locationConfirmedAt: meta.at,
        })),
      };

    case "LOCATION_CONFIRMED":
      return {
        ...s,
        steps: updateStep(e.payload.stepId, (st) => ({ ...st, locationConfirmedAt: meta.at })),
      };

    case "LOAD_MISPLACED_REPORTED":
      return {
        ...s,
        openMisplacement: {
          id: e.payload.reportId,
          expectedStepId: e.payload.expectedStepId,
          expectedLabel: e.payload.expectedLabel,
          reportedStepId: e.payload.reportedStepId,
          reportedLabel: e.payload.reportedLabel,
          reportedById: meta.actorId,
          reportedAt: meta.at,
        },
      };

    case "MISPLACEMENT_DISMISSED":
      return { ...s, openMisplacement: null };

    case "STEP_FILLED_BY_ADMIN":
      return {
        ...s,
        steps: updateStep(e.payload.stepId, (st) => ({
          ...st,
          status: "COMPLETED",
          completedAt: meta.at,
          seals: {
            ...st.seals,
            CYCLE: { userId: meta.actorId, quantity: e.payload.quantity, at: meta.at },
          },
        })),
      };

    case "LOAD_RELOCATED": {
      const to = e.payload.toStepId;
      return {
        ...s,
        openMisplacement: null,
        workflowState: to ? "IN_PROCESS" : "ROUTE_COMPLETED",
        inventoryState: to ? s.inventoryState : "PRE_WAREHOUSE",
        currentStepId: to,
        steps: to
          ? updateStep(to, (st) => ({
              ...st,
              status: "IN_PROCESS",
              arrivedAt: st.arrivedAt ?? meta.at,
              locationConfirmedAt: meta.at,
            }))
          : s.steps,
      };
    }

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
      const base = s.activeRework ? "REWORK" : "OK";
      return {
        ...s,
        openHolds,
        qualityState: openHolds.length > 0 ? "HOLD" : base,
        pendingReturn: s.pendingReturn?.holdId === e.payload.holdId ? null : s.pendingReturn,
      };
    }

    case "SCRAP_RECORDED":
      return {
        ...s,
        quantity: e.payload.to,
        qualityState: e.payload.to === 0 ? "SCRAP" : s.qualityState,
      };

    case "TICKET_PRINTED":
      return { ...s, printCount: s.printCount + 1 };

    case "PN_CORRECTED":
      return { ...s, partNumber: e.payload.to, productId: e.payload.toProductId };

    case "REWORK_STARTED": {
      const skipped = new Set(e.payload.skippedStepIds);
      const steps = s.steps.map((st) =>
        skipped.has(st.id) ? { ...st, status: "SKIPPED" as const } : st,
      );
      const added = e.payload.newSteps.map((n, i) => ({
        id: n.stepId,
        position: n.position,
        processId: n.processId,
        processCode: n.processCode,
        processName: n.processName,
        requiresQualitySeal: n.requiresQualitySeal,
        targetMinutes: n.targetMinutes,
        kind: "REWORK" as const,
        status: i === 0 ? ("IN_PROCESS" as const) : ("PENDING" as const),
        arrivedAt: i === 0 ? meta.at : null,
        completedAt: null,
        seals: {},
      }));
      return {
        ...s,
        steps: [...steps, ...added],
        currentStepId: added[0].id,
        workflowState: "IN_PROCESS",
        inventoryState: "PRODUCTION",
        qualityState: s.openHolds.length > 0 ? "HOLD" : "REWORK",
        activeRework: { id: e.payload.reworkId, lastStepId: added[added.length - 1].id },
      };
    }

    case "REWORK_COMPLETED":
      return {
        ...s,
        activeRework: null,
        qualityState: s.openHolds.length > 0 ? "HOLD" : "OK",
      };

    case "REWORK_SPLIT":
      return { ...s, quantity: e.payload.to };

    case "LOAD_LINKED":
      return e.payload.role === "SOURCE"
        ? {
            ...s,
            quantity: e.payload.to,
            workflowState: e.payload.to === 0 ? "CLOSED" : s.workflowState,
          }
        : { ...s, quantity: e.payload.to, revision: e.payload.targetRevision };

    case "SHIPMENT_COMPLETED": {
      const gone = e.payload.to === 0;
      return {
        ...s,
        quantity: e.payload.to,
        shipmentState: gone ? "SHIPPED" : "PARTIALLY_SHIPPED",
        inventoryState: gone ? "OUT" : s.inventoryState,
        workflowState: gone ? "CLOSED" : s.workflowState,
      };
    }

    case "PRE_WAREHOUSE_ENTERED":
      return {
        ...s,
        workflowState: "ROUTE_COMPLETED",
        inventoryState: "PRE_WAREHOUSE",
        currentStepId: null,
      };

    case "WAREHOUSE_ENTERED":
      return { ...s, inventoryState: "WAREHOUSE" };

    case "SHIP_STEP_COMPLETED": {
      const ids = new Set(e.payload.stepIds);
      return {
        ...s,
        steps: s.steps.map((st) =>
          ids.has(st.id) ? { ...st, status: "COMPLETED", completedAt: meta.at } : st,
        ),
      };
    }

    case "SHIP_STEP_REOPENED": {
      const ids = new Set(e.payload.stepIds);
      return {
        ...s,
        steps: s.steps.map((st) =>
          ids.has(st.id) ? { ...st, status: "PENDING", arrivedAt: null, completedAt: null } : st,
        ),
      };
    }

    case "LOAD_DEPLETED":
      return { ...s, workflowState: "DEPLETED" };
  }
}
