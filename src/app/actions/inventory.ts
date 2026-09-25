"use server";

import {
  addCampaignLocation,
  advanceCampaign,
  assignUser,
  captureCount,
  createCampaign,
  identifyForCount,
  removeCampaignLocation,
  resolveLine,
  unassignUser,
  upsertLocation,
  validateLocation,
  voidCount,
} from "@/application/inventory";
import { runAction, UNAUTHENTICATED, type ActionResult } from "@/app/lib/action-result";
import { getSessionUser, toActor } from "@/app/lib/session";
import type { Actor } from "@/domain/load/snapshot";
import { prisma } from "@/infrastructure/db/prisma";

/** Physical inventory actions. Access is decided by campaign assignments inside the use cases. */
async function run<T>(name: string, fn: (actor: Actor) => Promise<T>): Promise<ActionResult<T>> {
  const user = await getSessionUser();
  if (!user) return UNAUTHENTICATED;
  return runAction(name, () => fn(toActor(user)));
}
const deps = { db: prisma };

export async function identifyForCountAction(campaignLocationId: string, code: string) {
  return run("inv.identify", (a) => identifyForCount(prisma, a, campaignLocationId, code));
}
export async function captureCountAction(req: unknown) {
  return run("inv.capture", (a) => captureCount(deps, a, req));
}
export async function voidCountAction(req: unknown) {
  return run("inv.void", (a) => voidCount(deps, a, req));
}
export async function resolveLineAction(req: unknown) {
  return run("inv.resolve", (a) => resolveLine(deps, a, req));
}
export async function validateLocationAction(req: unknown) {
  return run("inv.validate", (a) => validateLocation(deps, a, req));
}
export async function createCampaignAction(req: unknown) {
  return run("inv.createCampaign", (a) => createCampaign(deps, a, req));
}
export async function addCampaignLocationAction(req: unknown) {
  return run("inv.addLocation", (a) => addCampaignLocation(deps, a, req));
}
export async function removeCampaignLocationAction(req: unknown) {
  return run("inv.removeLocation", (a) => removeCampaignLocation(deps, a, req));
}
export async function assignUserAction(req: unknown) {
  return run("inv.assign", (a) => assignUser(deps, a, req));
}
export async function unassignUserAction(req: unknown) {
  return run("inv.unassign", (a) => unassignUser(deps, a, req));
}
export async function advanceCampaignAction(req: unknown) {
  return run("inv.advance", (a) => advanceCampaign(deps, a, req));
}
export async function upsertLocationAction(req: unknown) {
  return run("inv.upsertLocation", (a) => upsertLocation(deps, a, req));
}
