"use server";

import {
  correctPartNumberUseCase,
  linkLoadsUseCase,
  reworkUseCase,
} from "@/application/load-operations";
import { getLoadView, type LoadView } from "@/application/queries/load-view";
import { getReturnCandidates } from "@/application/queries/operations";
import { registerReturnUseCase } from "@/application/returns";
import { convertToVariantsUseCase } from "@/application/load-conversion";
import { enterWarehouseUseCase } from "@/application/warehouse-entry";
import { relocateLoadUseCase } from "@/application/load-relocate";
import { loadAtDockUseCase, recordConfirmationPrintUseCase } from "@/application/dock";
import { purgeLoadUseCase, restoreLoadUseCase, trashLoadUseCase } from "@/application/load-trash";
import {
  addShipmentItemUseCase,
  cancelShipmentUseCase,
  confirmShipmentUseCase,
  createShipmentUseCase,
  removeShipmentItemUseCase,
  scheduleShipmentUseCase,
} from "@/application/shipments";
import { runAction, UNAUTHENTICATED, type ActionResult } from "@/app/lib/action-result";
import { getSessionUser, toActor } from "@/app/lib/session";
import { DomainError } from "@/domain/errors";
import { assertCan } from "@/domain/permissions";
import type { Actor } from "@/domain/load/snapshot";
import { prisma } from "@/infrastructure/db/prisma";

/**
 * Server actions for phase 5 operations. Each one authenticates, then delegates to a use case
 * that re-checks permissions in the domain and validates input with Zod.
 */
async function run<T>(name: string, fn: (actor: Actor) => Promise<T>): Promise<ActionResult<T>> {
  const user = await getSessionUser();
  if (!user) return UNAUTHENTICATED;
  return runAction(name, () => fn(toActor(user)));
}

const deps = { db: prisma };

export async function previewLoadAction(code: string): Promise<ActionResult<LoadView>> {
  const user = await getSessionUser();
  if (!user) return UNAUTHENTICATED;
  return runAction("previewLoad", async () => {
    const view = await getLoadView(prisma, code, user);
    if (!view)
      throw new DomainError("NOT_FOUND", `No existe la carga “${code}”. Revisa el ticket.`);
    return view;
  });
}

export async function linkAction(req: unknown) {
  return run("link", (a) => linkLoadsUseCase(deps, a, req));
}
export async function reworkAction(req: unknown) {
  return run("rework", (a) => reworkUseCase(deps, a, req));
}
export async function correctPnAction(req: unknown) {
  return run("correctPn", (a) => correctPartNumberUseCase(deps, a, req));
}
export async function enterWarehouseAction(req: unknown) {
  return run("enterWarehouse", (a) => enterWarehouseUseCase(deps, a, req));
}
export async function convertAction(req: unknown) {
  return run("convert", (a) => convertToVariantsUseCase(deps, a, req));
}
export async function relocateLoadAction(req: unknown) {
  return run("relocateLoad", (a) => relocateLoadUseCase(deps, a, req));
}
export async function trashLoadAction(req: unknown) {
  return run("trashLoad", (a) => trashLoadUseCase(deps, a, req));
}
export async function restoreLoadAction(req: unknown) {
  return run("restoreLoad", (a) => restoreLoadUseCase(deps, a, req));
}
export async function purgeLoadAction(req: unknown) {
  return run("purgeLoad", (a) => purgeLoadUseCase(deps, a, req));
}
export async function createShipmentAction(req: unknown) {
  return run("createShipment", (a) => createShipmentUseCase(deps, a, req));
}
export async function scheduleShipmentAction(req: unknown) {
  return run("scheduleShipment", (a) => scheduleShipmentUseCase(deps, a, req));
}
export async function recordConfirmationPrintAction(req: unknown) {
  return run("recordConfirmationPrint", (a) => recordConfirmationPrintUseCase(deps, a, req));
}
export async function loadAtDockAction(req: unknown) {
  return run("loadAtDock", (a) => loadAtDockUseCase(deps, a, req));
}
export async function addShipmentItemAction(req: unknown) {
  return run("addShipmentItem", (a) => addShipmentItemUseCase(deps, a, req));
}
export async function removeShipmentItemAction(req: unknown) {
  return run("removeShipmentItem", (a) => removeShipmentItemUseCase(deps, a, req));
}
export async function cancelShipmentAction(req: unknown) {
  return run("cancelShipment", (a) => cancelShipmentUseCase(deps, a, req));
}
export async function confirmShipmentAction(req: unknown) {
  return run("confirmShipment", (a) => confirmShipmentUseCase(deps, a, req));
}
export async function registerReturnAction(req: unknown) {
  return run("registerReturn", (a) => registerReturnUseCase(deps, a, req));
}

export async function returnCandidatesAction(code: string) {
  return run("returnCandidates", async (a) => {
    assertCan(a.role, "return.register");
    const r = await getReturnCandidates(prisma, code);
    if (!r) throw new DomainError("NOT_FOUND", `No existe la carga “${code}”.`);
    return r;
  });
}
