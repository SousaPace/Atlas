import { DomainError } from "../errors";
import type { LoadEvent } from "../events";
import { assertCan, can, hasAdminAuthority, type Action } from "../permissions";
import { evolve } from "./evolve";
import { purgeDateOf } from "./trash";
import type { NewStep } from "../events";
import {
  currentStep,
  isShipStep,
  pendingShipSteps,
  stepLabel,
  type Actor,
  type Ctx,
  type LoadSnapshot,
  type StepSnapshot,
} from "./snapshot";

export type LoadCommand =
  | { type: "CONFIRM_CYCLE" }
  | {
      type: "CHANGE_QUANTITY";
      newQuantity: number;
      reason?: string | null;
      /** Catalog reason (BR-39), resolved by the application; comment is free text. */
      reasonId?: string | null;
      comment?: string | null;
    }
  | { type: "CANCEL_VALIDATION"; reason: string }
  | { type: "RESOLVE_INCREASE"; discrepancyId: string; approve: boolean; note: string }
  | { type: "SEAL_QUALITY" }
  | { type: "MOVE" }
  | { type: "PLACE_HOLD"; reason: string; reasonId?: string | null; comment?: string | null }
  | { type: "RELEASE_HOLD"; holdId: string; comment: string }
  | { type: "ENTER_WAREHOUSE" }
  /** Print vs reprint is decided by the server from the load history (BR-27). */
  | { type: "RECORD_TICKET_PRINT"; copies: number; format: string; reason?: string | null }
  | {
      type: "RECORD_SCRAP";
      quantity: number;
      reason: string;
      reasonId?: string | null;
      comment?: string | null;
    }
  | {
      type: "RESOLVE_HOLD_TO_SCRAP";
      holdId: string;
      quantity: number;
      reason: string;
      reasonId?: string | null;
      comment?: string | null;
    }
  | {
      type: "START_REWORK";
      quantity: number;
      reason: string;
      returnToPosition: number;
      reasonId?: string | null;
      comment?: string | null;
    }
  | {
      type: "CORRECT_PART_NUMBER";
      toProductId: string;
      toPartNumber: string;
      toProductActive: boolean;
      reason: string;
    }
  // Internal commands: built by use cases, never accepted from the client as-is.
  | { type: "SHIP_QUANTITY"; shipmentId: string; shipmentNumber: string; quantity: number }
  /** BR-54: the load's box was scanned onto the truck → its SHIP step is fulfilled. */
  | { type: "COMPLETE_SHIP"; shipmentNumber: string; dock: number }
  /** BR-54: the scanned box left that truck (item removed, shipment cancelled) → SHIP reopens. */
  | { type: "REOPEN_SHIP"; shipmentNumber: string; reason: string }
  /**
   * BR-55: "Estás escaneando LOAD-… en <proceso>: ¿confirmas que la carga se encuentra aquí?".
   * If the load finished its step, confirming moves it to the next one (the forklift no longer
   * records moves); otherwise it confirms the step it is at. Required before counting.
   */
  | { type: "CONFIRM_LOCATION" }
  /** BR-55: "No está aquí": where it really is (a route step, or free text). Blocks counting. */
  | {
      type: "REPORT_MISPLACED";
      reportedPosition?: number | null;
      reportedPlace?: string | null;
      note?: string | null;
    }
  /** BR-55: an admin dismisses the open "not here" report; the load stays where it was. */
  | { type: "DISMISS_MISPLACED"; note: string }
  /**
   * BR-55: an admin places the load at a later step of its route (targetPosition) or at the end of
   * the route (null → waits for its warehouse entry), filling every step it skipped. The password
   * is checked by the application before this command.
   */
  | { type: "RELOCATE"; targetPosition: number | null; note: string; filledStepIds?: string[] }
  /**
   * BR-55: completes one step the load skipped (CC seal by the admin at the load's quantity). Issued
   * by relocateLoadUseCase, one per step (each seal has its own event), before RELOCATE.
   */
  | { type: "FILL_STEP"; stepId: string }
  | {
      type: "RECORD_RETURN_RECEIVED";
      returnId: string;
      returnLoadId: string;
      returnLoadCode: string;
      shipmentNumber: string;
      quantity: number;
      reason: string;
    }
  | {
      type: "DISPOSITION_RETURN";
      resolution: "RESTOCK" | "SCRAP" | "REWORK";
      note: string;
      /** REWORK only: process of the ORIGINAL load's frozen route to return to (BR-28). */
      returnToPosition?: number | null;
    }
  // BR-45: built by the trash use cases after checking the user's password.
  | { type: "TRASH_LOAD"; reason: string }
  | { type: "RESTORE_LOAD"; comment?: string | null };

export type LoadCommandType = LoadCommand["type"];

export type Decision = { events: LoadEvent[]; state: LoadSnapshot };

const COMMAND_ACTION: Record<LoadCommandType, Action> = {
  CONFIRM_CYCLE: "cycle.confirm",
  CHANGE_QUANTITY: "cycle.changeQuantity",
  CANCEL_VALIDATION: "cycle.cancel",
  RESOLVE_INCREASE: "quantity.resolveIncrease",
  SEAL_QUALITY: "quality.seal",
  MOVE: "load.move",
  PLACE_HOLD: "hold.place",
  RELEASE_HOLD: "hold.release",
  ENTER_WAREHOUSE: "warehouse.enter",
  RECORD_TICKET_PRINT: "ticket.print",
  RECORD_SCRAP: "scrap.record",
  RESOLVE_HOLD_TO_SCRAP: "hold.resolveToScrap",
  START_REWORK: "rework.start",
  CORRECT_PART_NUMBER: "pn.correct",
  SHIP_QUANTITY: "shipment.ship", // BR-52: only issued by confirming a shipment
  COMPLETE_SHIP: "shipment.load", // BR-54: only issued by the dock scan
  REOPEN_SHIP: "shipment.load",
  CONFIRM_LOCATION: "location.confirm",
  REPORT_MISPLACED: "location.confirm",
  DISMISS_MISPLACED: "load.relocate",
  RELOCATE: "load.relocate", // BR-55: issued by relocateLoadUseCase after the password check
  FILL_STEP: "load.relocate",
  RECORD_RETURN_RECEIVED: "return.register",
  DISPOSITION_RETURN: "return.disposition",
  TRASH_LOAD: "load.trash",
  RESTORE_LOAD: "load.trash",
};

/** Commands the floor/admin UI never offers directly (they are steps of larger use cases). */
const INTERNAL: ReadonlySet<LoadCommandType> = new Set([
  "SHIP_QUANTITY",
  "RECORD_RETURN_RECEIVED",
  "COMPLETE_SHIP",
  "REOPEN_SHIP",
  "RELOCATE",
  "FILL_STEP",
]);

// ───────────────────────── Shared guards ─────────────────────────

/** BR-45: a load in the trash admits nothing but its restore. */
function assertNotTrashed(s: LoadSnapshot) {
  if (!s.trash) return;
  throw new DomainError(
    "LOAD_TRASHED",
    `La carga ${s.code} está en el basurero. Un administrador debe reactivarla antes de operarla.`,
  );
}

function assertNotClosed(s: LoadSnapshot) {
  assertNotTrashed(s); // multi-load operations (link, rework split) reach here without guard()
  if (s.workflowState === "DEPLETED") {
    throw new DomainError(
      "LOAD_CLOSED",
      `La carga ${s.code} quedó vacía (0 piezas). Se conserva solo para trazabilidad.`,
    );
  }
  if (s.workflowState === "CLOSED" || s.inventoryState === "OUT") {
    throw new DomainError(
      "LOAD_CLOSED",
      `La carga ${s.code} está cerrada; ya no admite operaciones.`,
    );
  }
}

function assertNoHold(s: LoadSnapshot) {
  if (s.openHolds.length === 0) return;
  const h = s.openHolds[0];
  const more = s.openHolds.length > 1 ? ` (+${s.openHolds.length - 1} HOLD más)` : "";
  throw new DomainError(
    "LOAD_ON_HOLD",
    `La carga ${s.code} está en HOLD: ${h.reason}${more}. Calidad o Admin deben liberarla primero.`,
    { holdIds: s.openHolds.map((x) => x.id) },
  );
}

function assertNoPendingDiscrepancy(s: LoadSnapshot) {
  const d = s.pendingDiscrepancy;
  if (!d) return;
  throw new DomainError(
    "LOAD_BLOCKED",
    `La carga ${s.code} está bloqueada: aumento de cantidad pendiente de resolver (${d.previousQty} → ${d.proposedQty}).`,
    { discrepancyId: d.id },
  );
}

/** Load is free to advance: not closed, not on hold, not blocked by a discrepancy. */
export function assertOperable(s: LoadSnapshot) {
  assertNotClosed(s);
  assertNoHold(s);
  assertNoPendingDiscrepancy(s);
}

/** Load is at a route step in production, waiting for Cycle Counter validation. */
export function requireStepAwaitingCycle(s: LoadSnapshot): StepSnapshot {
  const st = currentStep(s);
  if (s.inventoryState !== "PRODUCTION" || !st) {
    throw new DomainError(
      "INVALID_STATE",
      `La carga ${s.code} ya no está en un proceso de producción.`,
    );
  }
  if (st.seals.CYCLE) {
    throw new DomainError(
      "SEAL_DUPLICATE",
      `Cycle Counter ya validó ${stepLabel(st)} para esta carga.`,
    );
  }
  return st;
}

/**
 * BR-55: where an admin relocation puts the load (targetPosition, or null = end of the route) and
 * which production steps before it the load did not finish (they get filled).
 */
export function relocationPlan(
  s: LoadSnapshot,
  targetPosition: number | null,
): { target: StepSnapshot | null; fill: StepSnapshot[] } {
  const curPos = currentStep(s)?.position ?? 0;
  let target: StepSnapshot | null = null;
  if (targetPosition != null) {
    target =
      s.steps.find(
        (x) =>
          x.position === targetPosition &&
          !isShipStep(x) &&
          (x.status === "PENDING" || x.status === "IN_PROCESS"),
      ) ?? null;
    if (!target || target.position < curPos) {
      throw new DomainError(
        "INVALID_INPUT",
        "Elige el proceso actual o uno posterior de la ruta (para regresar a un proceso usa Retrabajo).",
      );
    }
  }
  const until = target?.position ?? Infinity;
  const fill = s.steps.filter(
    (x) =>
      !isShipStep(x) &&
      x.position >= curPos &&
      x.position < until &&
      (x.status === "PENDING" || x.status === "IN_PROCESS"),
  );
  return { target, fill };
}

/** BR-55: an open "not here" report blocks counting and location confirmation. */
function assertNotMisplaced(s: LoadSnapshot) {
  const m = s.openMisplacement;
  if (!m) return;
  throw new DomainError(
    "LOAD_MISPLACED",
    `La carga ${s.code} se reportó fuera de lugar (está en ${m.reportedLabel}, no en ${m.expectedLabel}). Administración debe acomodarla antes de contarla.`,
  );
}

/** BR-55: the step can be counted only after confirming the load is physically there. */
export function requireCountableStep(s: LoadSnapshot): StepSnapshot {
  const st = requireStepAwaitingCycle(s);
  assertNotMisplaced(s);
  if (!st.locationConfirmedAt) {
    throw new DomainError(
      "LOCATION_UNCONFIRMED",
      `Primero confirma que la carga se encuentra en ${stepLabel(st)}.`,
    );
  }
  return st;
}

/**
 * BR-55: the step where the Cycle Counter must confirm the load is: the next production step when
 * the current one is finished (confirming moves it there), else the current step if not yet
 * confirmed. null = nothing to confirm.
 */
export function locationToConfirm(s: LoadSnapshot): { step: StepSnapshot; moves: boolean } | null {
  if (s.inventoryState !== "PRODUCTION") return null;
  const st = currentStep(s);
  if (!st) return null;
  if (st.status === "COMPLETED") {
    const next = nextPendingStep(s, st);
    return next ? { step: next, moves: true } : null;
  }
  if (st.status === "IN_PROCESS" && !st.locationConfirmedAt && !st.seals.CYCLE) {
    return { step: st, moves: false };
  }
  return null;
}

function nonBlank(value: string | null | undefined, field: string): string {
  const v = (value ?? "").trim();
  if (!v) throw new DomainError("INVALID_INPUT", `Falta capturar ${field}.`);
  return v;
}

function optional(value: string | null | undefined): string | null {
  const v = (value ?? "").trim();
  return v ? v : null;
}

/** Human description of the step's missing seal, or null if complete. */
export function missingSealMessage(st: StepSnapshot): string | null {
  if (!st.seals.CYCLE) return `Falta sello de Cycle Counter en ${stepLabel(st)}.`;
  if (st.requiresQualitySeal && !st.seals.QUALITY)
    return `Falta sello de Calidad en ${stepLabel(st)}.`;
  return null;
}

/** BR-54: SHIP is not a production step; it is fulfilled at the dock, never moved to. */
function nextPendingStep(s: LoadSnapshot, from: StepSnapshot): StepSnapshot | null {
  return (
    s.steps.find(
      (st) => st.position > from.position && st.status === "PENDING" && !isShipStep(st),
    ) ?? null
  );
}

export function locationOf(s: LoadSnapshot): { stepId: string | null; location: string } {
  const st = currentStep(s);
  if (st) return { stepId: st.id, location: stepLabel(st) };
  const labels = {
    PRODUCTION: "Producción",
    PRE_WAREHOUSE: "Entrada a almacén (por confirmar)",
    WAREHOUSE: "Almacén",
    OUT: "Fuera de planta",
  };
  return { stepId: null, location: labels[s.inventoryState] };
}

/** The automatic HOLD of a customer return is resolved only through its disposition. */
function assertNotReturnHold(s: LoadSnapshot, holdId: string) {
  if (s.pendingReturn?.holdId === holdId) {
    throw new DomainError(
      "INVALID_STATE",
      "Esta retención es de devolución: se resuelve con la disposición de la devolución.",
    );
  }
}

/**
 * BR-27 print scope. CYCLE_COUNTER, ADMIN and SUPERADMIN: any load. WAREHOUSE: customer-return loads and
 * material under its operation (pre-warehouse / warehouse).
 */
export function canPrintTicket(
  role: Actor["role"],
  s: Pick<LoadSnapshot, "code" | "inventoryState">,
): boolean {
  if (hasAdminAuthority(role) || role === "CYCLE_COUNTER") return true;
  if (role === "WAREHOUSE") {
    return (
      s.code.startsWith("RETURN-") ||
      s.inventoryState === "PRE_WAREHOUSE" ||
      s.inventoryState === "WAREHOUSE"
    );
  }
  return false;
}

function assertTicketScope(s: LoadSnapshot, actor: Pick<Actor, "role">) {
  if (!canPrintTicket(actor.role, s)) {
    throw new DomainError(
      "FORBIDDEN",
      `Almacén solo imprime tickets de devoluciones y de material por entrar a almacén o en almacén. ${s.code} está en producción.`,
    );
  }
}

/** Adds REWORK_COMPLETED when the step being completed is the last step of the active rework. */
function withReworkCompletion(s: LoadSnapshot, stepId: string, events: LoadEvent[]): LoadEvent[] {
  if (s.activeRework && s.activeRework.lastStepId === stepId) {
    events.push({ type: "REWORK_COMPLETED", payload: { reworkId: s.activeRework.id } });
  }
  return events;
}

function assertPositiveQty(q: number, max: number, what: string) {
  if (!Number.isInteger(q) || q < 1) {
    throw new DomainError(
      "INVALID_INPUT",
      `La cantidad de ${what} debe ser un entero mayor a cero.`,
    );
  }
  if (q > max) {
    throw new DomainError(
      "INVALID_INPUT",
      `La cantidad de ${what} (${q}) excede las ${max} piezas de la carga.`,
    );
  }
}

/**
 * Rework route (BR-04): return to process X (a completed NORMAL step) and repeat X and every
 * following step of the original frozen route, as NEW steps of kind REWORK.
 */
export function planReworkSteps(
  s: LoadSnapshot,
  returnToPosition: number,
  firstPosition: number,
  ctx: Ctx,
): { target: StepSnapshot; newSteps: NewStep[] } {
  // A customer-return load has no route of its own: it uses the ORIGINAL load's frozen route
  // (all of whose processes were already done) as reference (BR-28).
  const reference = s.referenceRoute;
  const pool = reference ?? s.steps;
  const target = pool.find((st) => st.position === returnToPosition);
  if (!target || target.kind !== "NORMAL" || (!reference && target.status !== "COMPLETED")) {
    throw new DomainError(
      "INVALID_INPUT",
      "Elige un proceso ya completado de la ruta original como destino del retrabajo.",
    );
  }
  const source = pool.filter((st) => st.kind === "NORMAL" && st.position >= target.position);
  return {
    target,
    newSteps: source.map((st, i) => ({
      stepId: ctx.newId(),
      position: firstPosition + i,
      processId: st.processId,
      processCode: st.processCode,
      processName: st.processName,
      requiresQualitySeal: st.requiresQualitySeal,
      targetMinutes: st.targetMinutes ?? null,
      routingSeq: st.routingSeq ?? null,
      stepClass: st.stepClass ?? "OPERATIONAL",
    })),
  };
}

export function assertReworkable(s: LoadSnapshot) {
  assertOperable(s);
  if (s.activeRework) {
    throw new DomainError(
      "INVALID_STATE",
      `La carga ${s.code} ya está en retrabajo; termínalo primero.`,
    );
  }
  if (!["PRODUCTION", "PRE_WAREHOUSE", "WAREHOUSE"].includes(s.inventoryState)) {
    throw new DomainError("INVALID_STATE", `La carga ${s.code} no está en planta.`);
  }
  if (!s.steps.some((st) => st.kind === "NORMAL" && st.status === "COMPLETED")) {
    throw new DomainError(
      "INVALID_STATE",
      `La carga ${s.code} no tiene procesos completados a los cuales regresar.`,
    );
  }
}

/** Scrap of `qty` pieces; reaching 0 leaves the load DEPLETED with quality SCRAP (history kept). */
function scrapEvents(
  s: LoadSnapshot,
  qty: number,
  rawReason: string,
  holdId: string | null,
  ctx: Ctx,
  catalog: { reasonId?: string | null; comment?: string | null } = {},
): LoadEvent[] {
  const reason = nonBlank(rawReason, "el motivo del scrap");
  assertPositiveQty(qty, s.quantity, "scrap");
  const { stepId, location } = locationOf(s);
  const to = s.quantity - qty;
  const events: LoadEvent[] = [
    {
      type: "SCRAP_RECORDED",
      payload: {
        scrapId: ctx.newId(),
        quantity: qty,
        from: s.quantity,
        to,
        reason,
        reasonId: catalog.reasonId ?? null,
        comment: optional(catalog.comment),
        stepId,
        location,
        holdId,
      },
    },
  ];
  if (to === 0) {
    events.push({
      type: "LOAD_DEPLETED",
      payload: { stepId, processCode: currentStep(s)?.processCode ?? null, reason },
    });
  }
  return events;
}

// ───────────────────────── Command handlers ─────────────────────────

type Handler<C extends LoadCommand> = {
  /** State preconditions (not input validation). Used for both execution and UI availability. */
  guard: (s: LoadSnapshot, actor: Pick<Actor, "role">) => void;
  run: (s: LoadSnapshot, cmd: C, actor: Actor, ctx: Ctx) => LoadEvent[];
};

type Handlers = { [K in LoadCommandType]: Handler<Extract<LoadCommand, { type: K }>> };

const handlers: Handlers = {
  CONFIRM_CYCLE: {
    guard: (s) => {
      assertOperable(s);
      requireCountableStep(s);
    },
    run: (s) => {
      const st = currentStep(s)!;
      // BR-55: Quality is no longer part of the process: the count completes the step.
      const events: LoadEvent[] = [
        {
          type: "CYCLE_SEALED",
          payload: { stepId: st.id, processCode: st.processCode, quantity: s.quantity },
        },
        { type: "PROCESS_COMPLETED", payload: { stepId: st.id, processCode: st.processCode } },
      ];
      withReworkCompletion(s, st.id, events);
      // BR-55: no forklift move after the last production step: the load waits for its
      // warehouse entry right away.
      if (!nextPendingStep(s, st)) {
        events.push({
          type: "PRE_WAREHOUSE_ENTERED",
          payload: {
            fromStepId: st.id,
            fromProcessCode: st.processCode,
            from: stepLabel(st),
            to: "Pre-almacén",
          },
        });
      }
      return events;
    },
  },

  CHANGE_QUANTITY: {
    guard: (s) => {
      assertOperable(s);
      requireCountableStep(s);
    },
    run: (s, cmd, _actor, ctx) => {
      const st = currentStep(s)!;
      const to = cmd.newQuantity;
      if (!Number.isInteger(to) || to < 0) {
        throw new DomainError(
          "INVALID_INPUT",
          "La nueva cantidad debe ser un número entero (0 o más).",
        );
      }
      if (to === s.quantity) {
        throw new DomainError(
          "INVALID_INPUT",
          `La cantidad física coincide con el sistema (${s.quantity}). Usa Confirmar.`,
        );
      }
      if (to < s.quantity) {
        // BR-23: reaching 0 requires a reason and leaves the load in a terminal state.
        const reason =
          to === 0
            ? nonBlank(cmd.reason, "el motivo (la carga quedará en 0)")
            : optional(cmd.reason);
        const events: LoadEvent[] = [
          {
            type: "QUANTITY_ADJUSTED",
            payload: {
              stepId: st.id,
              processCode: st.processCode,
              from: s.quantity,
              to,
              delta: to - s.quantity,
              reason,
              reasonId: cmd.reasonId ?? null,
              comment: optional(cmd.comment),
              cause: "DECREASE_BY_CC",
            },
          },
        ];
        if (to === 0) {
          events.push({
            type: "LOAD_DEPLETED",
            payload: { stepId: st.id, processCode: st.processCode, reason: reason! },
          });
        }
        return events;
      }
      return [
        {
          type: "QUANTITY_INCREASE_REQUESTED",
          payload: {
            discrepancyId: ctx.newId(),
            stepId: st.id,
            processCode: st.processCode,
            from: s.quantity,
            proposed: to,
            delta: to - s.quantity,
            reason: nonBlank(cmd.reason, "el motivo del aumento"),
          },
        },
      ];
    },
  },

  CANCEL_VALIDATION: {
    guard: (s) => {
      assertNotClosed(s);
      requireStepAwaitingCycle(s);
    },
    run: (s, cmd) => [
      {
        type: "VALIDATION_CANCELLED",
        payload: {
          stepId: s.currentStepId,
          reason: nonBlank(cmd.reason, "el motivo de la cancelación"),
        },
      },
    ],
  },

  RESOLVE_INCREASE: {
    guard: (s) => {
      assertNotClosed(s);
      if (!s.pendingDiscrepancy) {
        throw new DomainError(
          "INVALID_STATE",
          `La carga ${s.code} no tiene aumentos de cantidad pendientes.`,
        );
      }
    },
    run: (s, cmd) => {
      const d = s.pendingDiscrepancy!;
      if (d.id !== cmd.discrepancyId) {
        throw new DomainError(
          "STALE_STATE",
          "La solicitud de aumento ya no está vigente. Actualiza la pantalla.",
        );
      }
      const note = nonBlank(cmd.note, "una nota de resolución");
      if (!cmd.approve) {
        return [
          {
            type: "QUANTITY_INCREASE_REJECTED",
            payload: { discrepancyId: d.id, from: d.previousQty, proposed: d.proposedQty, note },
          },
        ];
      }
      const st = currentStep(s);
      return [
        {
          type: "QUANTITY_ADJUSTED",
          payload: {
            stepId: st?.id ?? null,
            processCode: st?.processCode ?? null,
            from: s.quantity,
            to: d.proposedQty,
            delta: d.proposedQty - s.quantity,
            reason: note,
            cause: "INCREASE_APPROVED",
            discrepancyId: d.id,
          },
        },
      ];
    },
  },

  SEAL_QUALITY: {
    guard: (s) => {
      assertOperable(s);
      const st = currentStep(s);
      if (s.inventoryState !== "PRODUCTION" || !st) {
        throw new DomainError(
          "INVALID_STATE",
          `La carga ${s.code} ya no está en un proceso de producción.`,
        );
      }
      if (!st.requiresQualitySeal) {
        throw new DomainError(
          "SEAL_NOT_REQUIRED",
          `${stepLabel(st)} no requiere sello de Calidad.`,
        );
      }
      if (!st.seals.CYCLE) {
        throw new DomainError(
          "SEAL_MISSING",
          `Cycle Counter debe validar ${stepLabel(st)} antes que Calidad.`,
        );
      }
      if (st.seals.QUALITY) {
        throw new DomainError(
          "SEAL_DUPLICATE",
          `Calidad ya selló ${stepLabel(st)} para esta carga.`,
        );
      }
    },
    run: (s) => {
      const st = currentStep(s)!;
      return withReworkCompletion(s, st.id, [
        {
          type: "QUALITY_SEALED",
          payload: { stepId: st.id, processCode: st.processCode, quantity: s.quantity },
        },
        { type: "PROCESS_COMPLETED", payload: { stepId: st.id, processCode: st.processCode } },
      ]);
    },
  },

  MOVE: {
    guard: (s) => {
      assertOperable(s);
      const st = currentStep(s);
      if (s.inventoryState !== "PRODUCTION" || !st) {
        throw new DomainError("INVALID_STATE", `La carga ${s.code} ya no está en producción.`);
      }
      if (st.status !== "COMPLETED") {
        const missing = missingSealMessage(st) ?? `${stepLabel(st)} no está completado.`;
        throw new DomainError("SEAL_MISSING", `No puedes mover esta carga. ${missing}`);
      }
    },
    run: (s) => {
      const from = currentStep(s)!;
      const next = nextPendingStep(s, from);
      if (next) {
        return [
          {
            type: "PROCESS_MOVED",
            payload: {
              fromStepId: from.id,
              toStepId: next.id,
              fromProcessCode: from.processCode,
              toProcessCode: next.processCode,
              from: stepLabel(from),
              to: stepLabel(next),
            },
          },
        ];
      }
      return [
        {
          type: "PRE_WAREHOUSE_ENTERED",
          payload: {
            fromStepId: from.id,
            fromProcessCode: from.processCode,
            from: stepLabel(from),
            to: "Pre-almacén",
          },
        },
      ];
    },
  },

  PLACE_HOLD: {
    guard: (s) => assertNotClosed(s),
    run: (s, cmd, _actor, ctx) => {
      const { stepId, location } = locationOf(s);
      return [
        {
          type: "HOLD_CREATED",
          payload: {
            holdId: ctx.newId(),
            stepId,
            location,
            reason: nonBlank(cmd.reason, "el motivo del HOLD"),
            reasonId: cmd.reasonId ?? null,
            comment: optional(cmd.comment),
          },
        },
      ];
    },
  },

  RELEASE_HOLD: {
    guard: (s) => {
      if (!s.openHolds.some((h) => h.id !== s.pendingReturn?.holdId)) {
        throw new DomainError(
          "INVALID_STATE",
          s.pendingReturn
            ? "Esta retención es de devolución: se resuelve con la disposición de la devolución."
            : `La carga ${s.code} no tiene HOLD abierto.`,
        );
      }
    },
    run: (s, cmd) => {
      assertNotReturnHold(s, cmd.holdId);
      if (!s.openHolds.some((h) => h.id === cmd.holdId)) {
        throw new DomainError(
          "STALE_STATE",
          "Ese HOLD ya fue liberado o no pertenece a esta carga.",
        );
      }
      return [
        {
          type: "HOLD_RELEASED",
          payload: {
            holdId: cmd.holdId,
            comment: nonBlank(cmd.comment, "el comentario de liberación"),
          },
        },
      ];
    },
  },

  ENTER_WAREHOUSE: {
    guard: (s) => {
      assertOperable(s);
      if (s.inventoryState === "WAREHOUSE") {
        throw new DomainError("INVALID_STATE", `La carga ${s.code} ya está en almacén.`);
      }
      if (s.inventoryState !== "PRE_WAREHOUSE") {
        throw new DomainError(
          "INVALID_STATE",
          `La carga ${s.code} debe completar su ruta antes de entrar a almacén.`,
        );
      }
    },
    run: () => [{ type: "WAREHOUSE_ENTERED", payload: { from: "Pre-almacén", to: "Almacén" } }],
  },

  RECORD_TICKET_PRINT: {
    guard: (s, actor) => {
      assertNotClosed(s);
      assertTicketScope(s, actor);
    },
    run: (s, cmd) => {
      if (!Number.isInteger(cmd.copies) || cmd.copies < 1 || cmd.copies > 10) {
        throw new DomainError("INVALID_INPUT", "Número de copias inválido (1 a 10).");
      }
      // BR-27: the history decides PRINT vs REPRINT; a reprint always needs a reason and
      // never creates a new load or Load ID.
      const reprint = s.printCount > 0;
      const reason = reprint
        ? nonBlank(cmd.reason, "el motivo de la reimpresión")
        : optional(cmd.reason);
      return [
        {
          type: "TICKET_PRINTED",
          payload: { copies: cmd.copies, format: cmd.format, reprint, reason },
        },
      ];
    },
  },
  RECORD_SCRAP: {
    // A HOLD blocks normal scrap: resolving a HOLD to scrap is its own explicit action.
    guard: (s) => {
      assertOperable(s);
      if (s.quantity < 1)
        throw new DomainError("INVALID_STATE", `La carga ${s.code} no tiene piezas.`);
    },
    run: (s, cmd, _actor, ctx) => scrapEvents(s, cmd.quantity, cmd.reason, null, ctx, cmd),
  },

  RESOLVE_HOLD_TO_SCRAP: {
    guard: (s) => {
      assertNotClosed(s);
      assertNoPendingDiscrepancy(s);
      if (!s.openHolds.some((h) => h.id !== s.pendingReturn?.holdId)) {
        throw new DomainError(
          "INVALID_STATE",
          s.pendingReturn
            ? "Esta retención es de devolución: se resuelve con la disposición de la devolución."
            : `La carga ${s.code} no tiene HOLD abierto.`,
        );
      }
    },
    run: (s, cmd, _actor, ctx) => {
      assertNotReturnHold(s, cmd.holdId);
      if (!s.openHolds.some((h) => h.id === cmd.holdId)) {
        throw new DomainError(
          "STALE_STATE",
          "Ese HOLD ya fue liberado o no pertenece a esta carga.",
        );
      }
      const reason = nonBlank(cmd.reason, "el motivo del scrap");
      return [
        {
          type: "HOLD_RELEASED",
          payload: { holdId: cmd.holdId, comment: reason, resolution: "SCRAP" },
        },
        ...scrapEvents(s, cmd.quantity, reason, cmd.holdId, ctx, cmd),
      ];
    },
  },

  START_REWORK: {
    guard: (s) => assertReworkable(s),
    run: (s, cmd, actor, ctx) => {
      if (cmd.quantity !== s.quantity) {
        throw new DomainError(
          "INVALID_INPUT",
          "Retrabajo parcial: se debe separar en una carga hija (usa la cantidad parcial).",
        );
      }
      const reason = nonBlank(cmd.reason, "el motivo del retrabajo");
      const maxPos = Math.max(...s.steps.map((st) => st.position));
      const { target, newSteps } = planReworkSteps(s, cmd.returnToPosition, maxPos + 1, ctx);
      const skipped = s.steps.filter((st) => st.status === "PENDING" || st.status === "IN_PROCESS");
      return [
        {
          type: "REWORK_STARTED",
          payload: {
            reworkId: ctx.newId(),
            quantity: s.quantity,
            reason,
            reasonId: cmd.reasonId ?? null,
            comment: optional(cmd.comment),
            returnToPosition: target.position,
            returnToProcessCode: target.processCode,
            administrative: hasAdminAuthority(actor.role),
            skippedStepIds: skipped.map((st) => st.id),
            newSteps,
            fromLocation: locationOf(s).location,
          },
        },
      ];
    },
  },

  CORRECT_PART_NUMBER: {
    // Identification fix is allowed even under HOLD: it does not advance the load.
    guard: (s) => assertNotClosed(s),
    run: (s, cmd) => {
      if (cmd.toProductId === s.productId) {
        throw new DomainError(
          "INVALID_INPUT",
          `La carga ya tiene el número de parte ${s.partNumber}.`,
        );
      }
      if (!cmd.toProductActive) {
        throw new DomainError(
          "INVALID_INPUT",
          `El número de parte ${cmd.toPartNumber} está inactivo.`,
        );
      }
      return [
        {
          type: "PN_CORRECTED",
          payload: {
            from: s.partNumber,
            to: cmd.toPartNumber,
            fromProductId: s.productId,
            toProductId: cmd.toProductId,
            reason: nonBlank(cmd.reason, "el motivo de la corrección"),
          },
        },
      ];
    },
  },

  SHIP_QUANTITY: {
    guard: (s) => {
      assertOperable(s);
      if (s.inventoryState !== "WAREHOUSE") {
        throw new DomainError(
          "INVALID_STATE",
          `La carga ${s.code} no está en almacén; no se puede embarcar.`,
        );
      }
    },
    run: (s, cmd) => {
      assertPositiveQty(cmd.quantity, s.quantity, "embarque");
      return [
        {
          type: "SHIPMENT_COMPLETED",
          payload: {
            shipmentId: cmd.shipmentId,
            shipmentNumber: cmd.shipmentNumber,
            quantity: cmd.quantity,
            from: s.quantity,
            to: s.quantity - cmd.quantity,
          },
        },
      ];
    },
  },

  CONFIRM_LOCATION: {
    guard: (s) => {
      assertOperable(s);
      assertNotMisplaced(s);
      if (!locationToConfirm(s)) {
        throw new DomainError(
          "INVALID_STATE",
          `La carga ${s.code} no tiene una ubicación por confirmar.`,
        );
      }
    },
    run: (s) => {
      const { step, moves } = locationToConfirm(s)!;
      if (moves) {
        const from = currentStep(s)!;
        return [
          {
            type: "PROCESS_MOVED",
            payload: {
              fromStepId: from.id,
              toStepId: step.id,
              fromProcessCode: from.processCode,
              toProcessCode: step.processCode,
              from: stepLabel(from),
              to: stepLabel(step),
            },
          },
        ];
      }
      return [
        {
          type: "LOCATION_CONFIRMED",
          payload: { stepId: step.id, processCode: step.processCode, place: stepLabel(step) },
        },
      ];
    },
  },

  REPORT_MISPLACED: {
    guard: (s) => {
      assertNotClosed(s);
      assertNotMisplaced(s);
      if (!locationToConfirm(s)) {
        throw new DomainError(
          "INVALID_STATE",
          `La carga ${s.code} no tiene una ubicación por confirmar.`,
        );
      }
    },
    run: (s, cmd, _actor, ctx) => {
      const { step } = locationToConfirm(s)!;
      let reportedStepId: string | null = null;
      let reportedLabel: string;
      if (cmd.reportedPosition != null) {
        const at = s.steps.find((x) => x.position === cmd.reportedPosition);
        if (!at)
          throw new DomainError("INVALID_INPUT", "Ese proceso no es de la ruta de esta carga.");
        if (at.id === step.id) {
          throw new DomainError(
            "INVALID_INPUT",
            `Indicaste el mismo proceso (${stepLabel(at)}); si está ahí, confírmalo.`,
          );
        }
        reportedStepId = at.id;
        reportedLabel = stepLabel(at);
      } else {
        reportedLabel = nonBlank(cmd.reportedPlace, "dónde se encuentra la carga");
      }
      return [
        {
          type: "LOAD_MISPLACED_REPORTED",
          payload: {
            reportId: ctx.newId(),
            expectedStepId: step.id,
            expectedLabel: stepLabel(step),
            reportedStepId,
            reportedLabel,
            note: optional(cmd.note),
          },
        },
      ];
    },
  },

  DISMISS_MISPLACED: {
    guard: (s) => {
      if (!s.openMisplacement) {
        throw new DomainError(
          "INVALID_STATE",
          `La carga ${s.code} no tiene aviso de fuera de lugar.`,
        );
      }
    },
    run: (s, cmd) => [
      {
        type: "MISPLACEMENT_DISMISSED",
        payload: { reportId: s.openMisplacement!.id, note: nonBlank(cmd.note, "una nota") },
      },
    ],
  },

  FILL_STEP: {
    guard: (s) => {
      assertOperable(s);
      if (s.inventoryState !== "PRODUCTION") {
        throw new DomainError("INVALID_STATE", `La carga ${s.code} ya no está en producción.`);
      }
    },
    run: (s, cmd) => {
      const cur = currentStep(s);
      const st = s.steps.find((x) => x.id === cmd.stepId);
      if (
        !st ||
        isShipStep(st) ||
        (st.status !== "PENDING" && st.status !== "IN_PROCESS") ||
        st.position < (cur?.position ?? 0) ||
        st.seals.CYCLE
      ) {
        throw new DomainError("INVALID_INPUT", "Ese paso no se puede rellenar.");
      }
      return [
        {
          type: "STEP_FILLED_BY_ADMIN",
          payload: { stepId: st.id, processCode: st.processCode, quantity: s.quantity },
        },
      ];
    },
  },

  RELOCATE: {
    guard: (s) => {
      assertOperable(s);
      if (s.inventoryState !== "PRODUCTION") {
        throw new DomainError("INVALID_STATE", `La carga ${s.code} ya no está en producción.`);
      }
    },
    run: (s, cmd) => {
      const note = nonBlank(cmd.note, "el motivo");
      const cur = currentStep(s);
      const { target, fill } = relocationPlan(s, cmd.targetPosition);
      if (fill.length) {
        throw new DomainError(
          "INVALID_STATE",
          `Faltan por rellenar: ${fill.map((x) => stepLabel(x)).join(", ")}.`,
        );
      }
      return [
        {
          type: "LOAD_RELOCATED",
          payload: {
            fromStepId: cur?.id ?? null,
            from: cur ? stepLabel(cur) : "Sin proceso",
            toStepId: target?.id ?? null,
            to: target ? stepLabel(target) : "Entrada a almacén",
            note,
            filledStepIds: cmd.filledStepIds ?? [],
            reportId: s.openMisplacement?.id ?? null,
          },
        },
      ];
    },
  },

  COMPLETE_SHIP: {
    guard: (s) => {
      assertOperable(s);
      if (s.inventoryState !== "WAREHOUSE") {
        throw new DomainError(
          "INVALID_STATE",
          `La carga ${s.code} no está en almacén; no puede subir al camión.`,
        );
      }
    },
    run: (s, cmd) => {
      const steps = pendingShipSteps(s);
      if (!steps.length) return [];
      return [
        {
          type: "SHIP_STEP_COMPLETED",
          payload: {
            stepIds: steps.map((st) => st.id),
            processCode: steps[0].processCode,
            shipmentNumber: cmd.shipmentNumber,
            dock: cmd.dock,
          },
        },
      ];
    },
  },

  REOPEN_SHIP: {
    guard: (s) => assertNotTrashed(s),
    run: (s, cmd) => {
      const steps = s.steps.filter((st) => isShipStep(st) && st.status === "COMPLETED");
      if (!steps.length) return [];
      return [
        {
          type: "SHIP_STEP_REOPENED",
          payload: {
            stepIds: steps.map((st) => st.id),
            processCode: steps[0].processCode,
            shipmentNumber: cmd.shipmentNumber,
            reason: cmd.reason,
          },
        },
      ];
    },
  },

  RECORD_RETURN_RECEIVED: {
    // Informative event on the original load, which is usually CLOSED (fully shipped).
    guard: (s) => {
      if (s.shipmentState === "NOT_SHIPPED") {
        throw new DomainError("INVALID_STATE", `La carga ${s.code} nunca se embarcó.`);
      }
    },
    run: (_s, cmd) => [
      {
        type: "RETURN_RECEIVED",
        payload: {
          returnId: cmd.returnId,
          returnLoadId: cmd.returnLoadId,
          returnLoadCode: cmd.returnLoadCode,
          shipmentNumber: cmd.shipmentNumber,
          quantity: cmd.quantity,
          reason: cmd.reason,
        },
      },
    ],
  },

  DISPOSITION_RETURN: {
    guard: (s) => {
      assertNotClosed(s);
      if (!s.pendingReturn) {
        throw new DomainError(
          "INVALID_STATE",
          `La carga ${s.code} no es una devolución pendiente de disposición.`,
        );
      }
    },
    run: (s, cmd, _actor, ctx) => {
      const r = s.pendingReturn!;
      const note = nonBlank(cmd.note, "la nota de disposición");
      const head: LoadEvent = {
        type: "RETURN_DISPOSITIONED",
        payload: { returnId: r.id, resolution: cmd.resolution, note },
      };
      if (cmd.resolution === "REWORK") {
        // BR-28: the RETURN load itself runs the rework (the original is never reopened).
        if (!cmd.returnToPosition) {
          throw new DomainError("INVALID_INPUT", "Elige el proceso al que regresa el retrabajo.");
        }
        const { target, newSteps } = planReworkSteps(s, cmd.returnToPosition, 1, ctx);
        return [
          head,
          {
            type: "HOLD_RELEASED",
            payload: { holdId: r.holdId, comment: note, resolution: "RETURN_REWORK" },
          },
          {
            type: "REWORK_STARTED",
            payload: {
              reworkId: ctx.newId(),
              quantity: s.quantity,
              reason: note,
              returnToPosition: target.position,
              returnToProcessCode: target.processCode,
              administrative: false,
              skippedStepIds: [],
              newSteps,
              fromLocation: locationOf(s).location,
            },
          },
        ];
      }
      if (cmd.resolution === "RESTOCK") {
        // BR-26: back to the normal gate — pre-warehouse → warehouse (RCV is on paper, BR-44).
        return [
          head,
          {
            type: "HOLD_RELEASED",
            payload: { holdId: r.holdId, comment: note, resolution: "RETURN_RESTOCK" },
          },
        ];
      }
      return [
        head,
        {
          type: "HOLD_RELEASED",
          payload: { holdId: r.holdId, comment: note, resolution: "SCRAP" },
        },
        ...scrapEvents(s, s.quantity, note, r.holdId, ctx),
      ];
    },
  },

  TRASH_LOAD: {
    guard: (s) => {
      if (s.hasActivity) {
        throw new DomainError(
          "INVALID_STATE",
          `La carga ${s.code} ya tiene actividad (sellos, movimientos, cambios de cantidad, HOLD, scrap, retrabajo, enlaces, conteos o embarques). Solo se pueden mandar al basurero cargas recién creadas.`,
        );
      }
    },
    run: (_s, cmd, _actor, ctx) => [
      {
        type: "LOAD_TRASHED",
        payload: {
          reason: nonBlank(cmd.reason, "el motivo"),
          purgeAt: purgeDateOf(ctx.now).toISOString(),
        },
      },
    ],
  },

  RESTORE_LOAD: {
    guard: (s) => {
      if (!s.trash) {
        throw new DomainError("INVALID_STATE", `La carga ${s.code} no está en el basurero.`);
      }
    },
    run: (s, cmd) => [
      {
        type: "LOAD_RESTORED",
        payload: { trashedAt: s.trash!.at.toISOString(), comment: optional(cmd.comment) },
      },
    ],
  },
};

/** State preconditions of a command, with the trash rule (BR-45) applied to all of them. */
function guard(s: LoadSnapshot, type: LoadCommandType, actor: Pick<Actor, "role">) {
  if (type !== "RESTORE_LOAD") assertNotTrashed(s);
  handlers[type].guard(s, actor);
}

/**
 * Decides a command against the current snapshot. Throws DomainError on any violation.
 * Pure: no I/O, time and ids come from ctx.
 */
export function handleLoadCommand(
  s: LoadSnapshot,
  cmd: LoadCommand,
  actor: Actor,
  ctx: Ctx,
): Decision {
  assertCan(actor.role, COMMAND_ACTION[cmd.type]);
  const handler = handlers[cmd.type] as Handler<LoadCommand>;
  guard(s, cmd.type, actor);
  const events = handler.run(s, cmd, actor, ctx);
  const state = events.reduce(
    (acc, e) => evolve(acc, e, { at: ctx.now, actorId: actor.userId }),
    s,
  );
  return { events, state: { ...state, version: s.version + 1 } };
}

/** Commands this role could run right now (UI hint only; the server re-checks everything). */
export function availableCommands(s: LoadSnapshot, actor: Pick<Actor, "role">): LoadCommandType[] {
  return (Object.keys(handlers) as LoadCommandType[]).filter((type) => {
    if (INTERNAL.has(type) || !can(actor.role, COMMAND_ACTION[type])) return false;
    try {
      guard(s, type, actor);
      return true;
    } catch {
      return false;
    }
  });
}

/** Why a command is not possible now, as an operator message (null if possible). */
export function blockedReason(
  s: LoadSnapshot,
  type: LoadCommandType,
  actor: Pick<Actor, "role">,
): string | null {
  try {
    assertCan(actor.role, COMMAND_ACTION[type]);
    guard(s, type, actor);
    return null;
  } catch (e) {
    return e instanceof DomainError ? e.message : "Operación no disponible.";
  }
}
