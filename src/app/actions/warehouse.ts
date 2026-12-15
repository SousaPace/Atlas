"use server";

import { revalidatePath } from "next/cache";
import {
  createWarehouseBoxes,
  editWarehouseBox,
  removeWarehouseBox,
  routeStepsOf,
  warehouseSuggestions,
} from "@/application/warehouse";
import { runAction, UNAUTHENTICATED, type ActionResult } from "@/app/lib/action-result";
import { getSessionUser, toActor } from "@/app/lib/session";
import type { Actor } from "@/domain/load/snapshot";
import { assertCan } from "@/domain/permissions";
import { prisma } from "@/infrastructure/db/prisma";

/** FG/WIP warehouse actions (docs/WAREHOUSE.md). Permissions are checked in the use cases. */
async function run<T>(name: string, fn: (actor: Actor) => Promise<T>): Promise<ActionResult<T>> {
  const user = await getSessionUser();
  if (!user) return UNAUTHENTICATED;
  return runAction(name, () => fn(toActor(user)));
}
const deps = { db: prisma };

export async function createWarehouseBoxesAction(req: unknown) {
  const res = await run("wh.create", (a) => createWarehouseBoxes(deps, a, req));
  if (res.ok) revalidatePath("/almacen");
  return res;
}
export async function editWarehouseBoxAction(req: unknown) {
  const res = await run("wh.edit", (a) => editWarehouseBox(deps, a, req));
  if (res.ok) revalidatePath("/almacen", "layout");
  return res;
}
export async function removeWarehouseBoxAction(req: unknown) {
  const res = await run("wh.remove", (a) => removeWarehouseBox(deps, a, req));
  if (res.ok) revalidatePath("/almacen", "layout");
  return res;
}

/** For the form: steps of the part's current route and where to put the box. */
export async function warehouseHintsAction(kind: "WIP" | "FG", partNumber: string) {
  return run("wh.hints", async (a) => {
    assertCan(a.role, "warehouse.boxes.manage");
    const pn = partNumber.trim() || null;
    const [steps, suggestions] = await Promise.all([
      kind === "WIP" ? routeStepsOf(prisma, pn) : Promise.resolve([]),
      warehouseSuggestions(prisma, kind === "WIP" ? "WIP" : "FG", pn),
    ]);
    return { steps, suggestions };
  });
}
