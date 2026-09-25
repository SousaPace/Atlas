import { DomainError } from "../errors";
import type { LoadEvent } from "../events";
import { assertCan, can, type Action } from "../permissions";
import { evolve } from "./evolve";
import {
  currentStep,
  stepLabel,
  type Actor,
  type Ctx,
  type LoadSnapshot,
  type StepSnapshot,
} from "./snapshot";

export type LoadCommand =
  | { type: "CONFIRM_CYCLE" }
  | { type: "CHANGE_QUANTITY"; newQuantity: number; reason?: string | null }
  | { type: "CANCEL_VALIDATION"; reason: string }
  | { type: "RESOLVE_INCREASE"; discrepancyId: string; approve: boolean; note: string }
  | { type: "SEAL_QUALITY" }
  | { type: "MOVE" }
  | { type: "PLACE_HOLD"; reason: string; comment?: string | null }
  | { type: "RELEASE_HOLD"; holdId: string; comment: string }
  | { type: "APPROVE_RCV"; comment?: string | null }
  | { type: "REJECT_RCV"; reason: string }
  | { type: "ENTER_WAREHOUSE" }
  | { type: "RECORD_TICKET_PRINT"; copies: number; format: string; reprint: boolean };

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
  APPROVE_RCV: "rcv.approve",
  REJECT_RCV: "rcv.reject",
  ENTER_WAREHOUSE: "warehouse.enter",
  RECORD_TICKET_PRINT: "ticket.print",
};

// ───────────────────────── Shared guards ─────────────────────────

function assertNotClosed(s: LoadSnapshot) {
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
function assertOperable(s: LoadSnapshot) {
  assertNotClosed(s);
  assertNoHold(s);
  assertNoPendingDiscrepancy(s);
}

/** Load is at a route step in production, waiting for Cycle Counter validation. */
function requireStepAwaitingCycle(s: LoadSnapshot): StepSnapshot {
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

function nextPendingStep(s: LoadSnapshot, from: StepSnapshot): StepSnapshot | null {
  return s.steps.find((st) => st.position > from.position && st.status === "PENDING") ?? null;
}

function locationOf(s: LoadSnapshot): { stepId: string | null; location: string } {
  const st = currentStep(s);
  if (st) return { stepId: st.id, location: stepLabel(st) };
  const labels = {
    PRODUCTION: "Producción",
    PRE_WAREHOUSE: "Pre-almacén",
    WAREHOUSE: "Almacén",
    OUT: "Fuera de planta",
  };
  return { stepId: null, location: labels[s.inventoryState] };
}

// ───────────────────────── Command handlers ─────────────────────────

type Handler<C extends LoadCommand> = {
  /** State preconditions (not input validation). Used for both execution and UI availability. */
  guard: (s: LoadSnapshot) => void;
  run: (s: LoadSnapshot, cmd: C, actor: Actor, ctx: Ctx) => LoadEvent[];
};

type Handlers = { [K in LoadCommandType]: Handler<Extract<LoadCommand, { type: K }>> };

const handlers: Handlers = {
  CONFIRM_CYCLE: {
    guard: (s) => {
      assertOperable(s);
      requireStepAwaitingCycle(s);
    },
    run: (s) => {
      const st = currentStep(s)!;
      const events: LoadEvent[] = [
        {
          type: "CYCLE_SEALED",
          payload: { stepId: st.id, processCode: st.processCode, quantity: s.quantity },
        },
      ];
      if (!st.requiresQualitySeal) {
        events.push({
          type: "PROCESS_COMPLETED",
          payload: { stepId: st.id, processCode: st.processCode },
        });
      }
      return events;
    },
  },

  CHANGE_QUANTITY: {
    guard: (s) => {
      assertOperable(s);
      requireStepAwaitingCycle(s);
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
      return [
        {
          type: "QUALITY_SEALED",
          payload: { stepId: st.id, processCode: st.processCode, quantity: s.quantity },
        },
        { type: "PROCESS_COMPLETED", payload: { stepId: st.id, processCode: st.processCode } },
      ];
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
            comment: optional(cmd.comment),
          },
        },
      ];
    },
  },

  RELEASE_HOLD: {
    guard: (s) => {
      if (s.openHolds.length === 0) {
        throw new DomainError("INVALID_STATE", `La carga ${s.code} no tiene HOLD abierto.`);
      }
    },
    run: (s, cmd) => {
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

  APPROVE_RCV: {
    guard: (s) => {
      assertOperable(s);
      if (s.inventoryState !== "PRE_WAREHOUSE") {
        throw new DomainError(
          "INVALID_STATE",
          `RCV solo se aprueba en pre-almacén. La carga ${s.code} no ha completado su ruta.`,
        );
      }
      if (s.rcvApproved) {
        throw new DomainError("SEAL_DUPLICATE", `La carga ${s.code} ya tiene RCV aprobado.`);
      }
    },
    run: (_s, cmd, _actor, ctx) => [
      {
        type: "RCV_APPROVED",
        payload: { rcvReviewId: ctx.newId(), comment: optional(cmd.comment) },
      },
    ],
  },

  // BR-12: a rejection never routes the load back automatically (the cause is unknown).
  // It places a HOLD that Quality/Admin resolve; the load cannot enter the warehouse meanwhile.
  REJECT_RCV: {
    guard: (s) => handlers.APPROVE_RCV.guard(s),
    run: (s, cmd, _actor, ctx) => {
      const reason = nonBlank(cmd.reason, "el motivo del rechazo");
      const { stepId, location } = locationOf(s);
      return [
        { type: "RCV_REJECTED", payload: { rcvReviewId: ctx.newId(), reason, location } },
        {
          type: "HOLD_CREATED",
          payload: {
            holdId: ctx.newId(),
            stepId,
            location,
            reason: `Rechazo RCV: ${reason}`,
            comment: null,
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
          `La carga ${s.code} debe completar su ruta y pasar por pre-almacén.`,
        );
      }
      if (!s.rcvApproved) {
        throw new DomainError("RCV_MISSING", `No puede entrar a almacén: falta aprobación de RCV.`);
      }
    },
    run: () => [{ type: "WAREHOUSE_ENTERED", payload: { from: "Pre-almacén", to: "Almacén" } }],
  },

  RECORD_TICKET_PRINT: {
    guard: (s) => assertNotClosed(s),
    run: (_s, cmd) => {
      if (!Number.isInteger(cmd.copies) || cmd.copies < 1 || cmd.copies > 10) {
        throw new DomainError("INVALID_INPUT", "Número de copias inválido (1 a 10).");
      }
      return [
        {
          type: "TICKET_PRINTED",
          payload: { copies: cmd.copies, format: cmd.format, reprint: cmd.reprint },
        },
      ];
    },
  },
};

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
  handler.guard(s);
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
    if (!can(actor.role, COMMAND_ACTION[type])) return false;
    try {
      handlers[type].guard(s);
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
    handlers[type].guard(s);
    return null;
  } catch (e) {
    return e instanceof DomainError ? e.message : "Operación no disponible.";
  }
}
