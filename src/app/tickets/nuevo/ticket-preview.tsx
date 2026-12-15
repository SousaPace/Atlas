"use client";

import { useEffect, useState, type ReactNode } from "react";
import type { TicketInfo } from "@/application/tickets";
import { labelFeedMs } from "@/infrastructure/printing/ticket-layout";
import { formatDateTime } from "@/ui/format";
import { LabelPrintSlot, type SlotPhase } from "@/ui/label-print-slot";
import { TicketLabel, type TicketCodes } from "@/ui/ticket-label";

/**
 * Live preview while creating a load: the SAME `TicketLabel` the ticket page prints, fed with
 * what the form will create. The load code does not exist until the load is created, so the
 * Load ID says "se asigna al crear" (user decision 2026-12-09, option A: no sequence number is
 * reserved or guessed) and the QR / Code 128 are SAMPLES of SAMPLE_LOAD_CODE at their exact
 * size and position, faded and marked MUESTRA (user, 2026-12-09). "Impreso por" is who is
 * creating it and the plant clock, as getTicketInfo prints them. Quantity is not on the ticket.
 *
 * Once the load is created (`printed`), the REAL ticket replaces the preview and is printed
 * right here, going into the print slot (user, 2026-12-09: create and print without leaving the
 * screen). Only then can this section be printed: the sample never reaches paper.
 */
export function TicketPreview({
  shopOrder,
  partNumber,
  printedBy,
  initialPrintedAt,
  timeZone,
  sampleCodes,
  printed,
  phase,
  onFed,
  after,
}: {
  shopOrder: string;
  /** Catalog part number once the typed one resolves; null while it does not. */
  partNumber: string | null;
  printedBy: string;
  initialPrintedAt: string;
  timeZone: string;
  sampleCodes: TicketCodes;
  /** The created load's ticket, being printed; null while it is a preview. */
  printed: { info: TicketInfo; codes: TicketCodes } | null;
  phase: SlotPhase;
  onFed: () => void;
  after?: ReactNode;
}) {
  const [printedAt, setPrintedAt] = useState(initialPrintedAt);
  useEffect(() => {
    const id = setInterval(() => setPrintedAt(formatDateTime(new Date(), timeZone)), 20_000);
    return () => clearInterval(id);
  }, [timeZone]);

  return (
    <section
      aria-label={printed ? `Ticket de ${printed.info.loadCode}` : "Vista previa del ticket"}
      className={`flex flex-col gap-2 lg:w-[108mm] lg:shrink-0 ${printed ? "print:block" : "print:hidden"}`}
    >
      <h2 className="text-sm font-semibold text-ink-2 print:hidden">
        {printed
          ? `Ticket de ${printed.info.loadCode} (100 × 150 mm)`
          : "Vista previa — así se imprimirá el ticket (100 × 150 mm)"}
      </h2>
      <LabelPrintSlot phase={phase} durationMs={labelFeedMs()} onFed={onFed} after={after}>
        {printed ? (
          <TicketLabel t={printed.info} codes={printed.codes} />
        ) : (
          <TicketLabel
            t={{
              loadCode: null,
              shopOrderNumber: shopOrder,
              partNumber: partNumber ?? "",
              printedBy,
              printedAt,
            }}
            codes={sampleCodes}
          />
        )}
      </LabelPrintSlot>
    </section>
  );
}
