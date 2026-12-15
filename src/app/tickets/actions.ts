"use server";

import { createLoadUseCase, type CreateLoadResult } from "@/application/create-load";
import type { LoadCommandResult } from "@/application/load-commands";
import {
  getTicketInfo,
  printOnZebra,
  recordBrowserPrint,
  type TicketInfo,
} from "@/application/tickets";
import { DomainError } from "@/domain/errors";
import { runAction, UNAUTHENTICATED, type ActionResult } from "@/app/lib/action-result";
import { getSessionUser, toActor } from "@/app/lib/session";
import { prisma } from "@/infrastructure/db/prisma";
import type { PrintingConfig } from "@/infrastructure/config/system-config";
import { NetworkZplPrinter } from "@/infrastructure/printing/network-printer";
import { WindowsQueueZplPrinter } from "@/infrastructure/printing/windows-queue-printer";
import { ticketCodeSvgs } from "@/infrastructure/printing/svg";
import type { TicketCodes } from "@/ui/ticket-label";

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
    printOnZebra(
      {
        db: prisma,
        printerFactory: (cfg: PrintingConfig) =>
          cfg.mode === "WINDOWS_ZPL"
            ? new WindowsQueueZplPrinter(cfg.queue!)
            : new NetworkZplPrinter(cfg.host!, cfg.port),
      },
      toActor(user),
      request,
    ),
  );
}

/**
 * The printable ticket of a load just created in "Crear ticket" (same data and codes as the
 * ticket page), so it can be printed there without leaving the screen. Read only.
 */
export async function ticketForPrintAction(
  loadCode: string,
): Promise<ActionResult<{ info: TicketInfo; codes: TicketCodes }>> {
  const user = await getSessionUser();
  if (!user) return UNAUTHENTICATED;
  return runAction("ticketForPrint", async () => {
    const info = await getTicketInfo(prisma, String(loadCode), toActor(user));
    if (!info) throw new DomainError("NOT_FOUND", "No existe la carga.");
    return { info, codes: ticketCodeSvgs(info.loadCode) };
  });
}
