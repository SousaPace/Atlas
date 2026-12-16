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
      /** Absent on loads created before the real catalog. */
      routingSeq?: number | null;
    }[];
  };
  /** BR-10: the shop order was already used by loads of other part numbers. Informative, auditable. */
  SHOP_ORDER_PN_DIFFERS: {
    shopOrderNumber: string;
    partNumber: string;
    otherPartNumbers: string[];
  };
  TICKET_PRINTED: { copies: number; format: string; reprint: boolean; reason?: string | null };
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
  /** BR-55: the Cycle Counter confirmed the load is physically at the step it already was. */
  LOCATION_CONFIRMED: { stepId: string; processCode: string; place: string };
  /** BR-55: the Cycle Counter said the load is NOT where Atlas expected it; counting is blocked. */
  LOAD_MISPLACED_REPORTED: {
    reportId: string;
    expectedStepId: string | null;
    expectedLabel: string;
    reportedStepId: string | null;
    reportedLabel: string;
    note: string | null;
  };
  /** BR-55: an admin dismissed a "not here" report (the load stays where it was). */
  MISPLACEMENT_DISMISSED: { reportId: string; note: string };
  /** BR-55: an admin relocation completed a step the load skipped (CC seal by the admin). */
  STEP_FILLED_BY_ADMIN: { stepId: string; processCode: string; quantity: number };
  /** BR-55: an admin placed the load at another step (or at the warehouse entry), with password. */
  LOAD_RELOCATED: {
    fromStepId: string | null;
    from: string;
    /** null = route finished: the load waits for its warehouse entry. */
    toStepId: string | null;
    to: string;
    note: string;
    filledStepIds: string[];
    reportId: string | null;
  };
  QUANTITY_ADJUSTED: {
    stepId: string | null;
    processCode: string | null;
    from: number;
    to: number;
    delta: number;
    reason: string | null;
    /** Catalog reason (BR-39) and free comment; absent on older events and on increases. */
    reasonId?: string | null;
    comment?: string | null;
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
    reasonId?: string | null;
    comment: string | null;
  };
  HOLD_RELEASED: {
    holdId: string;
    comment: string;
    /** How the hold ended. Absent on events recorded before phase 5 (= RELEASED). */
    resolution?: "RELEASED" | "SCRAP" | "RETURN_RESTOCK" | "RETURN_REWORK";
  };
  PRE_WAREHOUSE_ENTERED: {
    fromStepId: string;
    fromProcessCode: string;
    from: string;
    to: "Pre-almacén";
  };
  RCV_APPROVED: { rcvReviewId: string; comment: string | null };
  RCV_REJECTED: {
    rcvReviewId: string;
    reason: string;
    reasonId?: string | null;
    comment?: string | null;
    location: string;
  };
  /** Scrap declared by Quality/Admin (never by Cycle Counter). holdId set when it resolves a HOLD. */
  SCRAP_RECORDED: {
    scrapId: string;
    quantity: number;
    from: number;
    to: number;
    reason: string;
    reasonId?: string | null;
    comment?: string | null;
    stepId: string | null;
    location: string;
    holdId: string | null;
  };
  /** BR-11: identification fix. The frozen route is NOT touched. */
  PN_CORRECTED: {
    from: string;
    to: string;
    fromProductId: string;
    toProductId: string;
    reason: string;
  };
  /** Full rework (BR-04): REWORK steps appended; pending originals skipped, never deleted. */
  REWORK_STARTED: {
    reworkId: string;
    quantity: number;
    reason: string;
    reasonId?: string | null;
    comment?: string | null;
    returnToPosition: number;
    returnToProcessCode: string;
    administrative: boolean;
    skippedStepIds: string[];
    newSteps: NewStep[];
    fromLocation: string;
    /** Set when the rework runs on a child split off a parent (BR-04b). */
    parentLoadId?: string;
  };
  REWORK_COMPLETED: { reworkId: string };
  /** Partial rework (BR-04b) on the PARENT: quantity moved to a child load. */
  REWORK_SPLIT: {
    reworkId: string;
    childLoadId: string;
    childCode: string;
    quantity: number;
    from: number;
    to: number;
    reason: string;
    returnToProcessCode: string;
    administrative: boolean;
  };
  /** First event of a child load created by a partial rework. */
  LOAD_SPLIT_CREATED: {
    parentLoadId: string;
    parentCode: string;
    reworkId: string;
    quantity: number;
    reason: string;
    partNumber: string;
    shopOrderNumber: string;
    route: {
      stepId: string;
      position: number;
      processCode: string;
      processName: string;
      requiresQualitySeal: boolean;
    }[];
  };
  /** BR-02/BR-03: link. On the source (pieces leave) and on the target (pieces arrive). */
  LOAD_LINKED: {
    role: "SOURCE" | "TARGET";
    otherLoadId: string;
    otherCode: string;
    quantity: number;
    from: number;
    to: number;
    targetRevision: number;
    stepLabel: string;
  };
  /** BR-13: pieces left the plant in a shipment (FOB, final). */
  SHIPMENT_COMPLETED: {
    shipmentId: string;
    shipmentNumber: string;
    quantity: number;
    from: number;
    to: number;
  };
  /** BR-14: recorded on the ORIGINAL load when part of a shipment comes back. */
  RETURN_RECEIVED: {
    returnId: string;
    returnLoadId: string;
    returnLoadCode: string;
    shipmentNumber: string;
    quantity: number;
    reason: string;
  };
  /** BR-14: first event of the NEW load that holds returned pieces. */
  RETURN_LOAD_CREATED: {
    returnId: string;
    originalLoadId: string;
    originalCode: string;
    shipmentId: string;
    shipmentNumber: string;
    shipmentItemId: string;
    quantity: number;
    reason: string;
    notes: string | null;
    partNumber: string;
    shopOrderNumber: string;
  };
  RETURN_DISPOSITIONED: {
    returnId: string;
    resolution: "RESTOCK" | "SCRAP" | "REWORK";
    note: string;
  };
  /** BR-23: quantity reached 0. Terminal. */
  LOAD_DEPLETED: { stepId: string | null; processCode: string | null; reason: string };
  WAREHOUSE_ENTERED: { from: "Pre-almacén"; to: "Almacén" };
  /** BR-54: the box was scanned onto the truck at the dock → the SHIP step(s) are fulfilled. */
  SHIP_STEP_COMPLETED: {
    stepIds: string[];
    processCode: string;
    shipmentNumber: string;
    dock: number;
  };
  /** BR-54: the box left that truck before it shipped (item removed / shipment cancelled). */
  SHIP_STEP_REOPENED: {
    stepIds: string[];
    processCode: string;
    shipmentNumber: string;
    reason: string;
  };
  /**
   * BR-46: at the machining step, pieces of the base part became their -M# variants. Each output
   * is a NEW load; the base keeps the rest (`to`) and is CLOSED when nothing is left.
   */
  LOAD_CONVERTED: {
    stepId: string;
    processCode: string;
    outputs: { childLoadId: string; childCode: string; partNumber: string; quantity: number }[];
    from: number;
    to: number;
  };
  /** BR-46: first event of a variant load born from a conversion. */
  LOAD_CONVERSION_CREATED: {
    parentLoadId: string;
    parentCode: string;
    parentPartNumber: string;
    code: string;
    partNumber: string;
    shopOrderNumber: string;
    quantity: number;
    routeVersionId: string;
    /** The variant's machining step, where it starts (already validated by the conversion). */
    atProcessCode: string;
    route: {
      stepId: string;
      position: number;
      processCode: string;
      processName: string;
      requiresQualitySeal: boolean;
      routingSeq: number | null;
      status: "SKIPPED" | "IN_PROCESS" | "PENDING";
    }[];
  };
  /** BR-45: load without activity sent to the trash; purged for good on `purgeAt`. */
  LOAD_TRASHED: { reason: string; purgeAt: string };
  /** BR-45: load brought back from the trash before its purge. */
  LOAD_RESTORED: { trashedAt: string; comment: string | null };
};

export type NewStep = {
  stepId: string;
  position: number;
  processId: string;
  processCode: string;
  processName: string;
  requiresQualitySeal: boolean;
  targetMinutes: number | null;
  routingSeq?: number | null;
  stepClass?: "OPERATIONAL" | "SYSTEM" | "REVIEW_REQUIRED";
};

export type LoadEventType = keyof LoadEventPayloads;

export type LoadEvent = {
  [K in LoadEventType]: { type: K; payload: LoadEventPayloads[K] };
}[LoadEventType];

/**
 * BR-45: events that are NOT activity. A load whose history has only these can go to the trash
 * (and be purged); any other event means the load was worked on. Mirrored by the database guard
 * load_purge_guard() (migration 20261214120000_load_trash).
 */
export const NON_ACTIVITY_EVENTS: ReadonlySet<LoadEventType> = new Set<LoadEventType>([
  "LOAD_CREATED",
  "SHOP_ORDER_PN_DIFFERS",
  "TICKET_PRINTED",
  "LOAD_TRASHED",
  "LOAD_RESTORED",
]);

export const EVENT_LABELS: Record<LoadEventType, string> = {
  LOAD_CREATED: "Carga creada",
  TICKET_PRINTED: "Ticket impreso",
  CYCLE_SEALED: "Sello Cycle Counter",
  QUALITY_SEALED: "Sello Calidad",
  PROCESS_COMPLETED: "Proceso completado",
  PROCESS_MOVED: "Movida a siguiente proceso",
  LOCATION_CONFIRMED: "Ubicación confirmada",
  LOAD_MISPLACED_REPORTED: "Reportada fuera de lugar",
  MISPLACEMENT_DISMISSED: "Aviso de fuera de lugar descartado",
  STEP_FILLED_BY_ADMIN: "Paso rellenado por administración",
  LOAD_RELOCATED: "Acomodada por administración",
  VALIDATION_CANCELLED: "Validación cancelada",
  QUANTITY_ADJUSTED: "Cantidad ajustada",
  QUANTITY_INCREASE_REQUESTED: "Aumento de cantidad solicitado",
  QUANTITY_INCREASE_REJECTED: "Aumento de cantidad rechazado",
  HOLD_CREATED: "HOLD colocado",
  HOLD_RELEASED: "HOLD liberado",
  PRE_WAREHOUSE_ENTERED: "Ruta terminada: enviada a almacén",
  RCV_APPROVED: "RCV aprobado",
  RCV_REJECTED: "RCV rechazado",
  LOAD_DEPLETED: "Carga vacía (0 piezas)",
  SHOP_ORDER_PN_DIFFERS: "Shop Order con otro número de parte",
  SCRAP_RECORDED: "Scrap registrado",
  PN_CORRECTED: "Número de parte corregido",
  REWORK_STARTED: "Retrabajo iniciado",
  REWORK_COMPLETED: "Retrabajo completado",
  REWORK_SPLIT: "Retrabajo parcial (carga hija)",
  LOAD_SPLIT_CREATED: "Carga hija creada (retrabajo)",
  LOAD_LINKED: "Enlace de cargas",
  SHIPMENT_COMPLETED: "Embarcada",
  RETURN_RECEIVED: "Devolución recibida",
  RETURN_LOAD_CREATED: "Carga de devolución creada",
  RETURN_DISPOSITIONED: "Disposición de devolución",
  WAREHOUSE_ENTERED: "Entrada a almacén confirmada",
  SHIP_STEP_COMPLETED: "SHIP: subida al camión",
  SHIP_STEP_REOPENED: "SHIP reabierto: bajó del camión",
  LOAD_CONVERTED: "Convertida a variante M",
  LOAD_CONVERSION_CREATED: "Carga creada por conversión",
  LOAD_TRASHED: "Enviada al basurero",
  LOAD_RESTORED: "Reactivada del basurero",
};
