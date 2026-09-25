import { z } from "zod";
import { DomainError } from "@/domain/errors";
import { parseScannedCode } from "@/domain/ids";
import type { Actor } from "@/domain/load/snapshot";
import { assertCan } from "@/domain/permissions";
import type { PrismaClient } from "@/generated/prisma/client";
import { getConfig } from "@/infrastructure/config/system-config";
import type { TicketData } from "@/infrastructure/printing/ticket-layout";
import { buildTicketZpl } from "@/infrastructure/printing/zpl";
import { formatDateTime } from "@/ui/format";
import type { LabelPrinter } from "./ports";
import { executeLoadCommand } from "./load-commands";
import type { Deps } from "./deps";

export type TicketInfo = TicketData & { version: number; alreadyPrinted: boolean };

/** Data printed on the ticket. "Impreso por" is whoever prints it now. */
export async function getTicketInfo(
  db: PrismaClient,
  rawCode: string,
  actor: Actor,
  now = new Date(),
) {
  assertCan(actor.role, "ticket.print");
  const code = parseScannedCode(rawCode);
  if (!code) return null;
  const load = await db.load.findUnique({
    where: { code },
    select: {
      code: true,
      version: true,
      product: { select: { partNumber: true } },
      shopOrder: { select: { number: true } },
      _count: { select: { events: { where: { type: "TICKET_PRINTED" } } } },
    },
  });
  if (!load) return null;
  const { timeZone } = await getConfig(db, "shifts");
  return {
    loadCode: load.code,
    shopOrderNumber: load.shopOrder.number,
    partNumber: load.product.partNumber,
    printedBy: actor.displayName,
    printedAt: formatDateTime(now, timeZone),
    version: load.version,
    alreadyPrinted: load._count.events > 0,
  } satisfies TicketInfo;
}

export const printRequestSchema = z.object({
  clientActionId: z.uuid(),
  loadCode: z.string().min(1).max(40),
  expectedVersion: z.number().int().min(1),
});

/** Records that the ticket was sent to the browser print dialog. */
export async function recordBrowserPrint(deps: Deps, actor: Actor, raw: unknown) {
  const req = printRequestSchema.parse(raw);
  const info = await getTicketInfo(deps.db, req.loadCode, actor);
  if (!info) throw new DomainError("NOT_FOUND", "No existe la carga.");
  return executeLoadCommand(deps, actor, {
    ...req,
    command: {
      type: "RECORD_TICKET_PRINT",
      copies: 1,
      format: "BROWSER_100x150",
      reprint: info.alreadyPrinted,
    },
  });
}

/**
 * Sends ZPL to the configured network Zebra, then records the print. If the printer is
 * unreachable nothing is recorded and the operator gets a clear message.
 */
export async function printOnNetworkZebra(
  deps: Deps & { printerFactory: (host: string, port: number) => LabelPrinter },
  actor: Actor,
  raw: unknown,
) {
  const req = printRequestSchema.parse(raw);
  const cfg = await getConfig(deps.db, "printing");
  if (cfg.mode !== "NETWORK_ZPL" || !cfg.host) {
    throw new DomainError(
      "INVALID_STATE",
      "No hay impresora Zebra de red configurada. Usa Imprimir (navegador).",
    );
  }
  const info = await getTicketInfo(deps.db, req.loadCode, actor);
  if (!info) throw new DomainError("NOT_FOUND", "No existe la carga.");
  const printer = deps.printerFactory(cfg.host, cfg.port);
  try {
    await printer.send(buildTicketZpl(info, { dpi: cfg.dpi, darkness: cfg.darkness }));
  } catch (e) {
    console.error("[print] zebra send failed", e);
    throw new DomainError(
      "INVALID_STATE",
      `No se pudo enviar a la impresora ${printer.name}. Revisa que esté encendida y conectada.`,
    );
  }
  return executeLoadCommand(deps, actor, {
    ...req,
    command: {
      type: "RECORD_TICKET_PRINT",
      copies: 1,
      format: `ZPL_${cfg.dpi}DPI`,
      reprint: info.alreadyPrinted,
    },
  });
}
