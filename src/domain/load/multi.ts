import { DomainError } from "../errors";
import type { LoadEvent } from "../events";
import { assertCan, hasAdminAuthority } from "../permissions";
import {
  assertOperable,
  assertReworkable,
  locationOf,
  missingSealMessage,
  planReworkSteps,
  requireCountableStep,
} from "./commands";
import { formatLoadCode } from "../ids";
import { freezeRoute, type FrozenStep, type RouteTemplateStep } from "./create";
import { evolve } from "./evolve";
import {
  currentStep,
  isShipStep,
  stepLabel,
  type Actor,
  type Ctx,
  type LoadSnapshot,
  type StepSnapshot,
} from "./snapshot";

/**
 * Operations that involve more than one load. Genealogy is a first-class output: every
 * operation returns the lineage edge(s) to persist, and NO load loses its id or its history.
 */

export type Lineage = {
  parentLoadId: string;
  childLoadId: string;
  quantity: number;
  kind: "MERGE" | "SPLIT" | "RETURN" | "CONVERSION";
  childRevision: number;
};

type Applied = { events: LoadEvent[]; state: LoadSnapshot };

function apply(s: LoadSnapshot, events: LoadEvent[], actor: Actor, ctx: Ctx): Applied {
  const state = events.reduce(
    (acc, e) => evolve(acc, e, { at: ctx.now, actorId: actor.userId }),
    s,
  );
  return { events, state: { ...state, version: s.version + 1 } };
}

function need(value: string | null | undefined, field: string): string {
  const v = (value ?? "").trim();
  if (!v) throw new DomainError("INVALID_INPUT", `Falta capturar ${field}.`);
  return v;
}

// ───────────────────────── Link (BR-02, BR-03, BR-20, BR-25) ─────────────────────────

function remainingRoute(s: LoadSnapshot, from: StepSnapshot): string {
  return s.steps
    .filter((st) => st.position >= from.position && (st.id === from.id || st.status === "PENDING"))
    .map((st) => st.processCode)
    .join(">");
}

/**
 * FORKLIFT moves `quantity` pieces from `source` (A) into `target` (B).
 * B keeps its Load ID and gets revision+1 (LOAD-000002-m1); A keeps its ID and history and is
 * CLOSED only if emptied. Partial take from A is allowed (BR-03).
 *
 * BR-25 (V1, no exceptions): both loads in production, same PN, same process, same validation
 * state, same remaining frozen route; none on HOLD, in rework, in the warehouse or shipped.
 */
export function linkLoads(
  source: LoadSnapshot,
  target: LoadSnapshot,
  quantity: number,
  actor: Actor,
  ctx: Ctx,
): { source: Applied; target: Applied; lineage: Lineage } {
  assertCan(actor.role, "load.link");
  if (source.id === target.id) {
    throw new DomainError(
      "INVALID_INPUT",
      "Escaneaste la misma carga dos veces. Escanea la carga destino.",
    );
  }
  assertOperable(source);
  assertOperable(target);
  if (source.partNumber !== target.partNumber) {
    throw new DomainError(
      "INVALID_STATE",
      `No se pueden enlazar números de parte distintos (${source.partNumber} y ${target.partNumber}).`,
    );
  }
  const a = currentStep(source);
  const b = currentStep(target);
  if (
    source.inventoryState !== "PRODUCTION" ||
    target.inventoryState !== "PRODUCTION" ||
    !a ||
    !b
  ) {
    throw new DomainError(
      "INVALID_STATE",
      "Solo se enlazan cargas que están en un proceso de producción.",
    );
  }
  if (a.processCode !== b.processCode) {
    throw new DomainError(
      "INVALID_STATE",
      `Las cargas están en procesos distintos (${stepLabel(a)} y ${stepLabel(b)}). Deben estar en el mismo paso.`,
    );
  }
  const validated = (st: StepSnapshot) => st.status === "COMPLETED";
  if (validated(a) !== validated(b)) {
    const pending = missingSealMessage(validated(a) ? b : a) ?? "";
    throw new DomainError(
      "INVALID_STATE",
      `No se puede mezclar una carga validada con una sin validar en ${stepLabel(a)}. ${pending}`,
    );
  }
  if (remainingRoute(source, a) !== remainingRoute(target, b)) {
    throw new DomainError(
      "INVALID_STATE",
      "Las cargas tienen rutas restantes distintas; no se pueden enlazar.",
    );
  }
  if (source.activeRework || target.activeRework) {
    throw new DomainError("INVALID_STATE", "No se enlazan cargas en retrabajo.");
  }
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > source.quantity) {
    throw new DomainError(
      "INVALID_INPUT",
      `La cantidad a pasar debe estar entre 1 y ${source.quantity} (piezas de ${source.code}).`,
    );
  }

  const targetRevision = target.revision + 1;
  const label = stepLabel(a);
  const src = apply(
    source,
    [
      {
        type: "LOAD_LINKED",
        payload: {
          role: "SOURCE",
          otherLoadId: target.id,
          otherCode: target.code,
          quantity,
          from: source.quantity,
          to: source.quantity - quantity,
          targetRevision,
          stepLabel: label,
        },
      },
    ],
    actor,
    ctx,
  );
  const tgt = apply(
    target,
    [
      {
        type: "LOAD_LINKED",
        payload: {
          role: "TARGET",
          otherLoadId: source.id,
          otherCode: source.code,
          quantity,
          from: target.quantity,
          to: target.quantity + quantity,
          targetRevision,
          stepLabel: label,
        },
      },
    ],
    actor,
    ctx,
  );
  return {
    source: src,
    target: tgt,
    lineage: {
      parentLoadId: source.id,
      childLoadId: target.id,
      quantity,
      kind: "MERGE",
      childRevision: targetRevision,
    },
  };
}

// ───────────────────────── Partial rework split (BR-04b) ─────────────────────────

export type SplitResult = {
  parent: Applied;
  child: Applied & { initialState: LoadSnapshot };
  reworkId: string;
  returnTo: StepSnapshot;
  lineage: Lineage;
};

/**
 * Moves `quantity` pieces of `parent` into a NEW child load (`childCode`, e.g. LOAD-000001-R1)
 * that runs the rework route: process X and every following step of the parent's frozen route.
 * The parent keeps its ID, its route and the rest of the pieces. History is not copied:
 * the child references the parent through genealogy.
 */
export function splitForRework(
  parent: LoadSnapshot,
  input: {
    quantity: number;
    reason: string;
    returnToPosition: number;
    childCode: string;
    reasonId?: string | null;
    comment?: string | null;
  },
  actor: Actor,
  ctx: Ctx,
): SplitResult {
  assertCan(actor.role, "rework.start");
  assertReworkable(parent);
  const reason = need(input.reason, "el motivo del retrabajo");
  if (
    !Number.isInteger(input.quantity) ||
    input.quantity < 1 ||
    input.quantity >= parent.quantity
  ) {
    throw new DomainError(
      "INVALID_INPUT",
      `Retrabajo parcial: la cantidad debe estar entre 1 y ${parent.quantity - 1}. Para toda la carga usa la cantidad completa.`,
    );
  }
  const { target, newSteps } = planReworkSteps(parent, input.returnToPosition, 1, ctx);
  const reworkId = ctx.newId();
  const childId = ctx.newId();
  const administrative = hasAdminAuthority(actor.role);

  const parentApplied = apply(
    parent,
    [
      {
        type: "REWORK_SPLIT",
        payload: {
          reworkId,
          childLoadId: childId,
          childCode: input.childCode,
          quantity: input.quantity,
          from: parent.quantity,
          to: parent.quantity - input.quantity,
          reason,
          returnToProcessCode: target.processCode,
          administrative,
        },
      },
    ],
    actor,
    ctx,
  );

  // Child starts empty of history; its route is the rework route.
  const initialState: LoadSnapshot = {
    id: childId,
    code: input.childCode,
    revision: 0,
    version: 0,
    productId: parent.productId,
    partNumber: parent.partNumber,
    shopOrderNumber: parent.shopOrderNumber,
    quantity: input.quantity,
    workflowState: "IN_PROCESS",
    qualityState: "REWORK",
    inventoryState: "PRODUCTION",
    shipmentState: "NOT_SHIPPED",
    currentStepId: null,
    steps: [],
    openHolds: [],
    pendingDiscrepancy: null,
    activeRework: null,
    pendingReturn: null,
    printCount: 0,
    referenceRoute: null,
    trash: null,
    hasActivity: true, // born from a rework split: it has lineage
  };
  const childEvents: LoadEvent[] = [
    {
      type: "LOAD_SPLIT_CREATED",
      payload: {
        parentLoadId: parent.id,
        parentCode: parent.code,
        reworkId,
        quantity: input.quantity,
        reason,
        partNumber: parent.partNumber,
        shopOrderNumber: parent.shopOrderNumber,
        route: newSteps.map((n) => ({
          stepId: n.stepId,
          position: n.position,
          processCode: n.processCode,
          processName: n.processName,
          requiresQualitySeal: n.requiresQualitySeal,
        })),
      },
    },
    {
      type: "REWORK_STARTED",
      payload: {
        reworkId,
        quantity: input.quantity,
        reason,
        reasonId: input.reasonId ?? null,
        comment: input.comment?.trim() || null,
        returnToPosition: target.position,
        returnToProcessCode: target.processCode,
        administrative,
        skippedStepIds: [],
        newSteps,
        fromLocation: locationOf(parent).location,
        parentLoadId: parent.id,
      },
    },
  ];
  const child = apply(initialState, childEvents, actor, ctx);
  return {
    parent: parentApplied,
    child: { ...child, initialState },
    reworkId,
    returnTo: target,
    lineage: {
      parentLoadId: parent.id,
      childLoadId: childId,
      quantity: input.quantity,
      kind: "SPLIT",
      childRevision: 0,
    },
  };
}

// ───────────────────────── Conversion to -M# variants (BR-46) ─────────────────────────

/** "201-00724-001-M1" is a variant of "201-00724-001" (same piece after a machining change). */
export function isVariantOf(partNumber: string, basePartNumber: string): boolean {
  const base = basePartNumber.toUpperCase();
  const pn = partNumber.toUpperCase();
  return pn.startsWith(`${base}-M`) && /^\d+$/.test(pn.slice(base.length + 2));
}

/**
 * Where a load can be converted: Cycle Counter validation pending at a MACHINING step
 * (`isMachining`, CNC department) of a load in production, free to advance and not in rework.
 */
export function assertConvertible(s: LoadSnapshot, isMachining: (processId: string) => boolean) {
  assertOperable(s);
  if (s.activeRework || s.qualityState !== "OK") {
    throw new DomainError(
      "INVALID_STATE",
      `La carga ${s.code} está en retrabajo; la conversión a variante M se hace con piezas OK.`,
    );
  }
  const st = requireCountableStep(s); // BR-55: counted where the Cycle Counter confirmed it is
  if (!isMachining(st.processId)) {
    throw new DomainError(
      "INVALID_STATE",
      `La conversión a variante M se hace en el paso de maquinado (CNC); ${s.code} está en ${stepLabel(st)}.`,
    );
  }
  return st;
}

export type ConversionOutput = {
  sequence: number; // next load number (LOAD-000123)
  product: { id: string; partNumber: string; active: boolean };
  quantity: number;
  route: { versionId: string; steps: RouteTemplateStep[] };
};

export type ConvertedChild = {
  state: LoadSnapshot;
  frozenSteps: FrozenStep[];
  events: LoadEvent[];
  productId: string;
  routeVersionId: string;
  lineage: Lineage;
};

/**
 * BR-46. At the machining step the Cycle Counter splits a base load into its -M# variants
 * (e.g. 300 pcs of 201-00724-001 → 100 M1, 100 M2, 100 M3). The conversion IS the validation:
 *  - each variant becomes a NEW load (new Load ID and ticket) with its own frozen ERP route; the
 *    steps before its machining step are SKIPPED (the base load already went through them), its
 *    machining step gets the CC seal with the converted quantity and, unless it needs Quality,
 *    is completed: next is whatever its own route says (SHIP, SAND/FILE…);
 *  - the base load keeps the pieces not converted, which are validated at its machining step and
 *    follow its own route; if nothing is left it is CLOSED (never deleted, linked to its variants).
 */
export function convertToVariants(
  base: LoadSnapshot,
  outputs: ConversionOutput[],
  isMachining: (processId: string) => boolean,
  actor: Actor,
  ctx: Ctx,
): { base: Applied; children: ConvertedChild[] } {
  assertCan(actor.role, "load.convert");
  const st = assertConvertible(base, isMachining);
  if (outputs.length === 0) {
    throw new DomainError("INVALID_INPUT", "Captura cuántas piezas pasan a cada variante.");
  }
  const seen = new Set<string>();
  for (const o of outputs) {
    if (!isVariantOf(o.product.partNumber, base.partNumber)) {
      throw new DomainError(
        "INVALID_INPUT",
        `${o.product.partNumber} no es una variante M de ${base.partNumber}.`,
      );
    }
    if (seen.has(o.product.id)) {
      throw new DomainError("INVALID_INPUT", `${o.product.partNumber} está repetida.`);
    }
    seen.add(o.product.id);
    if (!Number.isInteger(o.quantity) || o.quantity < 1) {
      throw new DomainError(
        "INVALID_INPUT",
        `La cantidad de ${o.product.partNumber} debe ser un entero mayor a cero.`,
      );
    }
  }
  const total = outputs.reduce((a, o) => a + o.quantity, 0);
  if (total > base.quantity) {
    throw new DomainError(
      "INVALID_INPUT",
      `Las variantes suman ${total} piezas y la carga ${base.code} tiene ${base.quantity}.`,
    );
  }

  const children: ConvertedChild[] = outputs.map((o) => {
    const frozen = freezeRoute(o.route.steps, ctx);
    const k = frozen.findIndex((f) => isMachining(f.processId));
    if (k < 0) {
      throw new DomainError(
        "INVALID_STATE",
        `La ruta de ${o.product.partNumber} no tiene paso de maquinado (CNC); revísala en OLYMPUS.`,
      );
    }
    const steps: FrozenStep[] = frozen.map((f, i) => ({
      ...f,
      status: i < k ? "SKIPPED" : i === k ? "IN_PROCESS" : "PENDING",
      arrivedAt: i === k ? ctx.now : null,
      // BR-55: born where the Cycle Counter is converting it.
      locationConfirmedAt: i === k ? ctx.now : null,
    }));
    const at = steps[k];
    const id = ctx.newId();
    const code = formatLoadCode(o.sequence);
    const initial: LoadSnapshot = {
      id,
      code,
      revision: 0,
      version: 1,
      productId: o.product.id,
      partNumber: o.product.partNumber,
      shopOrderNumber: base.shopOrderNumber,
      quantity: o.quantity,
      workflowState: "IN_PROCESS",
      qualityState: "OK",
      inventoryState: "PRODUCTION",
      shipmentState: "NOT_SHIPPED",
      currentStepId: at.id,
      steps,
      openHolds: [],
      pendingDiscrepancy: null,
      activeRework: null,
      pendingReturn: null,
      printCount: 0,
      referenceRoute: null,
      trash: null,
      hasActivity: true, // born from a conversion: it has lineage
    };
    const events: LoadEvent[] = [
      {
        type: "LOAD_CONVERSION_CREATED",
        payload: {
          parentLoadId: base.id,
          parentCode: base.code,
          parentPartNumber: base.partNumber,
          code,
          partNumber: o.product.partNumber,
          shopOrderNumber: base.shopOrderNumber,
          quantity: o.quantity,
          routeVersionId: o.route.versionId,
          atProcessCode: at.processCode,
          route: steps.map((f) => ({
            stepId: f.id,
            position: f.position,
            processCode: f.processCode,
            processName: f.processName,
            requiresQualitySeal: f.requiresQualitySeal,
            routingSeq: f.routingSeq ?? null,
            status: f.status as "SKIPPED" | "IN_PROCESS" | "PENDING",
          })),
        },
      },
      {
        type: "CYCLE_SEALED",
        payload: { stepId: at.id, processCode: at.processCode, quantity: o.quantity },
      },
    ];
    // BR-55: the conversion is the count; no Quality. Last production step → warehouse entry.
    events.push(
      { type: "PROCESS_COMPLETED", payload: { stepId: at.id, processCode: at.processCode } },
      ...routeEndEvents(steps, at),
    );
    const state = events.reduce(
      (acc, e) => evolve(acc, e, { at: ctx.now, actorId: actor.userId }),
      initial,
    );
    return {
      state: { ...state, version: 1 },
      frozenSteps: steps,
      events,
      productId: o.product.id,
      routeVersionId: o.route.versionId,
      lineage: {
        parentLoadId: base.id,
        childLoadId: id,
        quantity: o.quantity,
        kind: "CONVERSION",
        childRevision: 0,
      },
    };
  });

  // Base: the converted pieces leave first, so the validation and completion below are of the
  // pieces that stay (process statistics then never count the same piece twice).
  const rest = base.quantity - total;
  const baseEvents: LoadEvent[] = [
    {
      type: "LOAD_CONVERTED",
      payload: {
        stepId: st.id,
        processCode: st.processCode,
        outputs: children.map((c) => ({
          childLoadId: c.state.id,
          childCode: c.state.code,
          partNumber: c.state.partNumber,
          quantity: c.state.quantity,
        })),
        from: base.quantity,
        to: rest,
      },
    },
  ];
  if (rest > 0) {
    baseEvents.push({
      type: "CYCLE_SEALED",
      payload: { stepId: st.id, processCode: st.processCode, quantity: rest },
    });
    baseEvents.push(
      { type: "PROCESS_COMPLETED", payload: { stepId: st.id, processCode: st.processCode } },
      ...routeEndEvents(base.steps, st),
    );
  }
  return { base: apply(base, baseEvents, actor, ctx), children };
}

/** BR-55: counting the last production step sends the load to its warehouse entry. */
function routeEndEvents(steps: StepSnapshot[], at: StepSnapshot): LoadEvent[] {
  const next = steps.find(
    (x) => x.position > at.position && x.status === "PENDING" && !isShipStep(x),
  );
  if (next) return [];
  return [
    {
      type: "PRE_WAREHOUSE_ENTERED",
      payload: {
        fromStepId: at.id,
        fromProcessCode: at.processCode,
        from: stepLabel(at),
        to: "Pre-almacén",
      },
    },
  ];
}

// ───────────────────────── Customer return (BR-14, BR-26) ─────────────────────────

export type ReturnInput = {
  returnId: string;
  code: string; // RETURN-LOAD-000001-R1
  quantity: number;
  alreadyReturned: number;
  shippedQuantity: number;
  reason: "RMA" | "PHYSICAL_EXCHANGE" | "OTHER";
  notes: string | null;
  shipment: { id: string; number: string; itemId: string; shipped: boolean };
};

const REASON_LABEL = { RMA: "RMA", PHYSICAL_EXCHANGE: "Cambio físico", OTHER: "Otro" } as const;

/**
 * Returned pieces become a NEW load linked to the original load and shipment item. The
 * original is never reactivated. The new load starts in pre-warehouse with a HOLD until
 * Quality decides the disposition (RESTOCK → pre-warehouse → warehouse, or SCRAP).
 */
export function receiveReturn(
  original: LoadSnapshot,
  input: ReturnInput,
  actor: Actor,
  ctx: Ctx,
): {
  original: Applied;
  created: Applied & { initialState: LoadSnapshot };
  holdId: string;
  lineage: Lineage;
} {
  assertCan(actor.role, "return.register");
  if (!input.shipment.shipped) {
    throw new DomainError(
      "INVALID_STATE",
      `El embarque ${input.shipment.number} no ha salido; no hay devolución posible.`,
    );
  }
  const available = input.shippedQuantity - input.alreadyReturned;
  if (!Number.isInteger(input.quantity) || input.quantity < 1 || input.quantity > available) {
    throw new DomainError(
      "INVALID_INPUT",
      `La cantidad devuelta debe estar entre 1 y ${available} (embarcadas ${input.shippedQuantity}, ya devueltas ${input.alreadyReturned}).`,
    );
  }
  const newId = ctx.newId();
  const holdId = ctx.newId();
  const notes = input.notes?.trim() || null;

  const orig = apply(
    original,
    [
      {
        type: "RETURN_RECEIVED",
        payload: {
          returnId: input.returnId,
          returnLoadId: newId,
          returnLoadCode: input.code,
          shipmentNumber: input.shipment.number,
          quantity: input.quantity,
          reason: input.reason,
        },
      },
    ],
    actor,
    ctx,
  );

  const initialState: LoadSnapshot = {
    id: newId,
    code: input.code,
    revision: 0,
    version: 0,
    productId: original.productId,
    partNumber: original.partNumber,
    shopOrderNumber: original.shopOrderNumber,
    quantity: input.quantity,
    workflowState: "ROUTE_COMPLETED",
    qualityState: "OK",
    inventoryState: "PRE_WAREHOUSE",
    shipmentState: "NOT_SHIPPED",
    currentStepId: null,
    steps: [],
    openHolds: [],
    pendingDiscrepancy: null,
    activeRework: null,
    pendingReturn: { id: input.returnId, holdId },
    printCount: 0,
    // The returned pieces went through the original's frozen route: rework reference (BR-28).
    referenceRoute: original.steps.filter((st) => st.kind === "NORMAL"),
    trash: null,
    hasActivity: true,
  };
  const created = apply(
    initialState,
    [
      {
        type: "RETURN_LOAD_CREATED",
        payload: {
          returnId: input.returnId,
          originalLoadId: original.id,
          originalCode: original.code,
          shipmentId: input.shipment.id,
          shipmentNumber: input.shipment.number,
          shipmentItemId: input.shipment.itemId,
          quantity: input.quantity,
          reason: input.reason,
          notes,
          partNumber: original.partNumber,
          shopOrderNumber: original.shopOrderNumber,
        },
      },
      {
        type: "HOLD_CREATED",
        payload: {
          holdId,
          stepId: null,
          location: "Por entrar a almacén",
          reason: `Devolución (${REASON_LABEL[input.reason]}) pendiente de disposición de Calidad`,
          comment: notes,
        },
      },
    ],
    actor,
    ctx,
  );
  return {
    original: orig,
    created: { ...created, initialState },
    holdId,
    lineage: {
      parentLoadId: original.id,
      childLoadId: newId,
      quantity: input.quantity,
      kind: "RETURN",
      childRevision: 0,
    },
  };
}
