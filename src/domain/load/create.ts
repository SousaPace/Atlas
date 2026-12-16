import { DomainError } from "../errors";
import type { LoadEvent } from "../events";
import { formatLoadCode } from "../ids";
import { assertCan } from "../permissions";
import { isShipStep } from "./snapshot";
import type { Actor, Ctx, LoadSnapshot, StepClass, StepSnapshot } from "./snapshot";

/** Technical limit for publishing / importing routes (not for creating loads). */
export const MAX_ROUTE_STEPS = 50;

export type RouteTemplateStep = {
  sequence: number;
  processId: string;
  processCode: string;
  /** "" when the operation has no description in the source. */
  processName: string;
  /** From the ROUTE STEP (BR-05 revised), never from the operation. */
  requiresQualitySeal: boolean;
  targetMinutes: number | null;
  processActive: boolean;
  routingSeq: number | null;
  stepClass: StepClass;
};

export type CreateLoadInput = {
  sequence: number; // from the DB sequence → LOAD-000001
  product: { id: string; partNumber: string; active: boolean };
  shopOrderNumber: string;
  /** Part numbers of OTHER loads already created under this shop order (BR-10). */
  shopOrderOtherPartNumbers?: string[];
  quantity: number;
  route: { versionId: string; steps: RouteTemplateStep[] };
};

export type FrozenStep = StepSnapshot & { targetMinutes: number | null };

export type CreatedLoad = {
  events: LoadEvent[];
  state: LoadSnapshot;
  frozenSteps: FrozenStep[];
};

/**
 * Freezes the product's current route into the load: a COPY of each step (process code,
 * name, quality requirement, target time) is made. Later route edits never touch it.
 */
export function freezeRoute(steps: RouteTemplateStep[], ctx: Ctx): FrozenStep[] {
  if (steps.length === 0) {
    throw new DomainError(
      "INVALID_STATE",
      "El producto no tiene ruta configurada. Pide que la publiquen en OLYMPUS.",
    );
  }
  // User decision 2026-12-09 (OLY-013): a ticket can always be printed, so creating a load is
  // never blocked by the route's step classes (former BR-48 lock), inactive processes or length.
  const ordered = [...steps].sort((a, b) => a.sequence - b.sequence);
  // BR-54: Quality seals the LAST PRODUCTION step (the one before SHIP), before the load enters
  // the warehouse; SHIP itself is fulfilled at the dock and never takes seals.
  let lastProduction = -1;
  ordered.forEach((s, i) => {
    if (!isShipStep(s)) lastProduction = i;
  });
  return ordered.map((s, i) => ({
    id: ctx.newId(),
    position: i + 1,
    processId: s.processId,
    processCode: s.processCode,
    processName: s.processName,
    requiresQualitySeal: isShipStep(s)
      ? false
      : s.requiresQualitySeal || (i === lastProduction && ordered.some(isShipStep)),
    targetMinutes: s.targetMinutes,
    routingSeq: s.routingSeq,
    stepClass: s.stepClass,
    kind: "NORMAL",
    status: i === 0 ? "IN_PROCESS" : "PENDING",
    arrivedAt: i === 0 ? ctx.now : null,
    completedAt: null,
    seals: {},
  }));
}

export function createLoad(input: CreateLoadInput, actor: Actor, ctx: Ctx): CreatedLoad {
  assertCan(actor.role, "load.create");
  // User decision 2026-12-09 (OLY-013): an inactive product (BR-38) does not block a new load.
  if (!Number.isInteger(input.quantity) || input.quantity < 1) {
    throw new DomainError("INVALID_INPUT", "La cantidad debe ser un número entero mayor a cero.");
  }
  const shopOrderNumber = input.shopOrderNumber.trim();
  if (!shopOrderNumber) throw new DomainError("INVALID_INPUT", "Falta capturar el Shop Order.");

  const frozenSteps = freezeRoute(input.route.steps, ctx);
  const id = ctx.newId();
  const code = formatLoadCode(input.sequence);

  const state: LoadSnapshot = {
    id,
    code,
    revision: 0,
    version: 1,
    productId: input.product.id,
    partNumber: input.product.partNumber,
    shopOrderNumber,
    quantity: input.quantity,
    workflowState: "IN_PROCESS",
    qualityState: "OK",
    inventoryState: "PRODUCTION",
    shipmentState: "NOT_SHIPPED",
    currentStepId: frozenSteps[0].id,
    steps: frozenSteps,
    openHolds: [],
    pendingDiscrepancy: null,
    activeRework: null,
    pendingReturn: null,
    printCount: 0,
    referenceRoute: null,
    trash: null,
    hasActivity: false,
  };

  const events: LoadEvent[] = [
    {
      type: "LOAD_CREATED",
      payload: {
        code,
        partNumber: input.product.partNumber,
        shopOrderNumber,
        quantity: input.quantity,
        routeVersionId: input.route.versionId,
        route: frozenSteps.map((s) => ({
          stepId: s.id,
          position: s.position,
          processCode: s.processCode,
          processName: s.processName,
          requiresQualitySeal: s.requiresQualitySeal,
          routingSeq: s.routingSeq ?? null,
        })),
      },
    },
  ];

  // BR-10: a shop order may legitimately span part numbers; never overwrite, always record.
  const others = [...new Set(input.shopOrderOtherPartNumbers ?? [])]
    .filter((pn) => pn !== input.product.partNumber)
    .sort();
  if (others.length > 0) {
    events.push({
      type: "SHOP_ORDER_PN_DIFFERS",
      payload: { shopOrderNumber, partNumber: input.product.partNumber, otherPartNumbers: others },
    });
  }

  return { events, state, frozenSteps };
}
