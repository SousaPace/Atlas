/**
 * Immutable load events. Every command produces one or more of these; the infrastructure
 * persists them append-only and projects them into the query tables.
 *
 * Payloads carry everything needed to (a) rebuild the timeline for humans and
 * (b) project the change, so the history stays meaningful even if master data changes.
 */

export type LoadEventPayloads = {
  LOAD_CREATED: {
    code: string;
    partNumber: string;
    shopOrderNumber: string;
    quantity: number;
    routeVersionId: string;
    route: {
      stepId: string;
      position: number;
      processCode: string;
      processName: string;
      requiresQualitySeal: boolean;
    }[];
  };
  /** BR-10: the shop order was already used by loads of other part numbers. Informative, auditable. */
  SHOP_ORDER_PN_DIFFERS: {
    shopOrderNumber: string;
    partNumber: string;
    otherPartNumbers: string[];
  };
  TICKET_PRINTED: { copies: number; format: string; reprint: boolean };
  CYCLE_SEALED: { stepId: string; processCode: string; quantity: number };
  QUALITY_SEALED: { stepId: string; processCode: string; quantity: number };
  PROCESS_COMPLETED: { stepId: string; processCode: string };
  /** BR-22: physical move by FORKLIFT. Origin/destination kept as readable labels too. */
  PROCESS_MOVED: {
    fromStepId: string;
    toStepId: string;
    fromProcessCode: string;
    toProcessCode: string;
    from: string;
    to: string;
  };
  VALIDATION_CANCELLED: { stepId: string | null; reason: string };
  QUANTITY_ADJUSTED: {
    stepId: string | null;
    processCode: string | null;
    from: number;
    to: number;
    delta: number;
    reason: string | null;
    /** DECREASE_BY_CC = loss detected by Cycle Counter; INCREASE_APPROVED = resolved discrepancy */
    cause: "DECREASE_BY_CC" | "INCREASE_APPROVED";
    discrepancyId?: string;
  };
  QUANTITY_INCREASE_REQUESTED: {
    discrepancyId: string;
    stepId: string | null;
    processCode: string | null;
    from: number;
    proposed: number;
    delta: number;
    reason: string;
  };
  QUANTITY_INCREASE_REJECTED: {
    discrepancyId: string;
    from: number;
    proposed: number;
    note: string;
  };
  HOLD_CREATED: {
    holdId: string;
    stepId: string | null;
    location: string;
    reason: string;
    comment: string | null;
  };
  HOLD_RELEASED: { holdId: string; comment: string };
  PRE_WAREHOUSE_ENTERED: {
    fromStepId: string;
    fromProcessCode: string;
    from: string;
    to: "Pre-almacén";
  };
  RCV_APPROVED: { rcvReviewId: string; comment: string | null };
  RCV_REJECTED: { rcvReviewId: string; reason: string; location: string };
  /** BR-23: quantity reached 0. Terminal. */
  LOAD_DEPLETED: { stepId: string | null; processCode: string | null; reason: string };
  WAREHOUSE_ENTERED: { from: "Pre-almacén"; to: "Almacén" };
};

export type LoadEventType = keyof LoadEventPayloads;

export type LoadEvent = {
  [K in LoadEventType]: { type: K; payload: LoadEventPayloads[K] };
}[LoadEventType];

export const EVENT_LABELS: Record<LoadEventType, string> = {
  LOAD_CREATED: "Carga creada",
  TICKET_PRINTED: "Ticket impreso",
  CYCLE_SEALED: "Sello Cycle Counter",
  QUALITY_SEALED: "Sello Calidad",
  PROCESS_COMPLETED: "Proceso completado",
  PROCESS_MOVED: "Movida a siguiente proceso",
  VALIDATION_CANCELLED: "Validación cancelada",
  QUANTITY_ADJUSTED: "Cantidad ajustada",
  QUANTITY_INCREASE_REQUESTED: "Aumento de cantidad solicitado",
  QUANTITY_INCREASE_REJECTED: "Aumento de cantidad rechazado",
  HOLD_CREATED: "HOLD colocado",
  HOLD_RELEASED: "HOLD liberado",
  PRE_WAREHOUSE_ENTERED: "Entrada a pre-almacén",
  RCV_APPROVED: "RCV aprobado",
  RCV_REJECTED: "RCV rechazado",
  LOAD_DEPLETED: "Carga vacía (0 piezas)",
  SHOP_ORDER_PN_DIFFERS: "Shop Order con otro número de parte",
  WAREHOUSE_ENTERED: "Entrada a almacén",
};
