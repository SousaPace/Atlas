import { createLoad, type RouteTemplateStep } from "../load/create";
import { handleLoadCommand, type LoadCommand } from "../load/commands";
import type { Actor, Ctx, LoadSnapshot } from "../load/snapshot";
import type { Role } from "../states";

let counter = 0;
export function testCtx(now = new Date("2026-09-25T15:00:00Z")): Ctx {
  return { now, newId: () => `id-${++counter}` };
}

export function actor(role: Role, userId = `user-${role.toLowerCase()}`): Actor {
  return { userId, role, displayName: role };
}

export const CC = actor("CYCLE_COUNTER");
export const CC2 = actor("CYCLE_COUNTER", "user-cc-2");
export const QA = actor("QUALITY");
export const FORK = actor("FORKLIFT");
export const RCV = actor("RCV");
export const WH = actor("WAREHOUSE");
export const ADMIN = actor("ADMIN");

export function step(
  sequence: number,
  code: string,
  name: string,
  requiresQualitySeal = false,
  routingSeq: number | null = null,
): RouteTemplateStep {
  return {
    sequence,
    processId: `proc-${code}`,
    processCode: code,
    processName: name,
    requiresQualitySeal,
    routingSeq,
    stepClass: "OPERATIONAL",
    targetMinutes: 60,
    processActive: true,
  };
}

/** Injection → Shot blast → Machining → 900 Final inspection (Quality). */
export const ROUTE_WITH_900 = [
  step(10, "100", "Inyección"),
  step(20, "200", "Granallado"),
  step(30, "300", "Maquinado"),
  step(40, "900", "Inspección final", true),
];

export const ROUTE_WITHOUT_900 = [step(10, "100", "Inyección"), step(20, "200", "Granallado")];

export function newLoad(route = ROUTE_WITH_900, quantity = 150): LoadSnapshot {
  return createLoad(
    {
      sequence: 1,
      product: { id: "prod-1", partNumber: "PN-1001", active: true },
      shopOrderNumber: "SO-5001",
      quantity,
      route: { versionId: "rv-1", steps: route },
    },
    CC,
    testCtx(),
  ).state;
}

export function run(s: LoadSnapshot, cmd: LoadCommand, who: Actor): LoadSnapshot {
  return handleLoadCommand(s, cmd, who, testCtx()).state;
}

/** Validates and moves through every step that does not need Quality. */
export function advanceToStep(s: LoadSnapshot, processCode: string): LoadSnapshot {
  let cur = s;
  while (cur.steps.find((x) => x.id === cur.currentStepId)?.processCode !== processCode) {
    cur = run(cur, { type: "CONFIRM_CYCLE" }, CC);
    cur = run(cur, { type: "MOVE" }, FORK);
  }
  return cur;
}
