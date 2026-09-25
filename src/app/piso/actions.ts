"use server";

import { executeLoadCommand, type LoadCommandResult } from "@/application/load-commands";
import { runAction, UNAUTHENTICATED, type ActionResult } from "@/app/lib/action-result";
import { getSessionUser, toActor } from "@/app/lib/session";
import { prisma } from "@/infrastructure/db/prisma";

/**
 * Single entry point for every floor command. Authentication and authorization are checked
 * here and again in the domain; the client payload is validated with Zod in the use case.
 */
export async function loadCommandAction(
  request: unknown,
): Promise<ActionResult<LoadCommandResult>> {
  const user = await getSessionUser();
  if (!user) return UNAUTHENTICATED;
  return runAction("loadCommand", () => executeLoadCommand({ db: prisma }, toActor(user), request));
}
