import { z } from "zod";
import { DomainError } from "@/domain/errors";
import { parseScannedCode } from "@/domain/ids";
import { canPrintTicket, type LoadCommand } from "@/domain/load/commands";
import type { Actor } from "@/domain/load/snapshot";
import { assertCan } from "@/domain/permissions";
import type { PrismaClient } from "@/generated/prisma/client";
import { getPlantTimeZone } from "@/infrastructure/config/shift-schedule";
import {
  directZebraLabel,
  getConfig,
  type PrintingConfig,
} from "@/infrastructure/config/system-config";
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
      inventoryState: true,
      trashedAt: true,
      product: { select: { partNumber: true } },
      shopOrder: { select: { number: true } },
      _count: { select: { events: { where: { type: "TICKET_PRINTED" } } } },
    },
  });
  if (!load) return null;
  if (load.trashedAt) {
    throw new DomainError(
      "LOAD_TRASHED",
      `La carga ${load.code} está en el basurero; no se imprime su ticket. Un administrador puede reactivarla.`,
    );
  }
  // BR-27 scope: e.g. WAREHOUSE prints returns and material under its operation only.
  if (!canPrintTicket(actor.role, load)) {
    throw new DomainError(
      "FORBIDDEN",
      `Tu rol no imprime el ticket de ${load.code} (está en ${load.inventoryState === "PRODUCTION" ? "producción" : load.inventoryState}).`,
    );
  }
  const timeZone = await getPlantTimeZone(db);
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
  /** Mandatory when the ticket was already printed (REPRINT); checked in the domain. */
  reason: z.string().trim().max(500).nullish(),
});

/** Records that the ticket was sent to the browser print dialog. */
export async function recordBrowserPrint(deps: Deps, actor: Actor, raw: unknown) {
  const req = printRequestSchema.parse(raw);
  const info = await getTicketInfo(deps.db, req.loadCode, actor);
  if (!info) throw new DomainError("NOT_FOUND", "No existe la carga.");
  // Typed on purpose: the use-case input is `unknown`, so this is where the compiler checks it.
  const command: LoadCommand = {
    type: "RECORD_TICKET_PRINT",
    copies: 1,
    format: "BROWSER_100x150",
    reason: req.reason ?? null,
  };
  return executeLoadCommand(deps, actor, {
    clientActionId: req.clientActionId,
    loadCode: req.loadCode,
    expectedVersion: req.expectedVersion,
    command,
  });
}

/**
 * Sends ZPL to the configured Zebra (network, or USB through a Windows queue), then records the
 * print. If the printer is unreachable nothing is recorded and the operator gets a clear message.
 */
export async function printOnZebra(
  deps: Deps & { printerFactory: (cfg: PrintingConfig) => LabelPrinter },
  actor: Actor,
  raw: unknown,
) {
  const req = printRequestSchema.parse(raw);
  const cfg = await getConfig(deps.db, "printing");
  if (!directZebraLabel(cfg)) {
    throw new DomainError(
      "INVALID_STATE",
      "No hay impresora Zebra directa configurada. Usa Imprimir (navegador).",
    );
  }
  const info = await getTicketInfo(deps.db, req.loadCode, actor);
  if (!info) throw new DomainError("NOT_FOUND", "No existe la carga.");
  if (info.alreadyPrinted && !req.reason?.trim()) {
    // Validate before touching the printer: a reprint needs its reason (BR-27).
    throw new DomainError("INVALID_INPUT", "Falta capturar el motivo de la reimpresión.");
  }
  const printer = deps.printerFactory(cfg);
  try {
    await printer.send(buildTicketZpl(info, { dpi: cfg.dpi, darkness: cfg.darkness }));
  } catch (e) {
    console.error("[print] zebra send failed", e);
    const msg = e instanceof Error ? e.message : "";
    // BR-57: administration sees every failed print in the news.
    await deps.db.auditLog
      .create({
        data: {
          actorId: actor.userId,
          action: "TICKET_PRINT_FAILED",
          entityType: "load",
          entityId: req.loadCode,
          metadata: { loadCode: req.loadCode, printer: printer.name, error: msg.slice(0, 500) },
        },
      })
      .catch(() => undefined);
    const stuck = /QUEUE_STUCK (\S+ \S+)/.exec(msg);
    if (stuck) {
      throw new DomainError(
        "INVALID_STATE",
        `La cola de impresión de Windows de ${printer.name} está detenida: hay un trabajo esperando desde ${stuck[1]}. No se registró la impresión. Revisa que la Zebra no esté en pausa; si sigue igual, hay que reiniciar el servicio de impresión de Windows o la PC.`,
      );
    }
    if (/STATUS_(\w+)/.test(msg)) {
      throw new DomainError(
        "INVALID_STATE",
        `La impresora ${printer.name} no está lista (${/STATUS_(\w+)/.exec(msg)![1]}). Revisa pausa, etiquetas y cinta.`,
      );
    }
    throw new DomainError(
      "INVALID_STATE",
      `No se pudo enviar a la impresora ${printer.name}. Revisa que esté encendida y conectada.`,
    );
  }
  // Typed on purpose: the use-case input is `unknown`, so this is where the compiler checks it.
  const command: LoadCommand = {
    type: "RECORD_TICKET_PRINT",
    copies: 1,
    format: `ZPL_${cfg.dpi}DPI`,
    reason: req.reason ?? null,
  };
  return executeLoadCommand(deps, actor, {
    clientActionId: req.clientActionId,
    loadCode: req.loadCode,
    expectedVersion: req.expectedVersion,
    command,
  });
}
