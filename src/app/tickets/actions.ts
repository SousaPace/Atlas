"use server";

import { createLoadUseCase, type CreateLoadResult } from "@/application/create-load";
import type { LoadCommandResult } from "@/application/load-commands";
import { printOnNetworkZebra, recordBrowserPrint } from "@/application/tickets";
import { runAction, UNAUTHENTICATED, type ActionResult } from "@/app/lib/action-result";
import { getSessionUser, toActor } from "@/app/lib/session";
import { prisma } from "@/infrastructure/db/prisma";
import { NetworkZplPrinter } from "@/infrastructure/printing/network-printer";

export async function createLoadAction(request: unknown): Promise<ActionResult<CreateLoadResult>> {
  const user = await getSessionUser();
  if (!user) return UNAUTHENTICATED;
  return runAction("createLoad", () => createLoadUseCase({ db: prisma }, toActor(user), request));
}

export async function browserPrintAction(
  request: unknown,
): Promise<ActionResult<LoadCommandResult>> {
  const user = await getSessionUser();
  if (!user) return UNAUTHENTICATED;
  return runAction("browserPrint", () =>
    recordBrowserPrint({ db: prisma }, toActor(user), request),
  );
}

export async function zebraPrintAction(request: unknown): Promise<ActionResult<LoadCommandResult>> {
  const user = await getSessionUser();
  if (!user) return UNAUTHENTICATED;
  return runAction("zebraPrint", () =>
    printOnNetworkZebra(
      { db: prisma, printerFactory: (host, port) => new NetworkZplPrinter(host, port) },
      toActor(user),
      request,
    ),
  );
}
