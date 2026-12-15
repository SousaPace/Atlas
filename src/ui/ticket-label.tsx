import type { CSSProperties } from "react";
import {
  TICKET_MM as L,
  TICKET_VIEW_MM as V,
  fitBand,
  shopOrderCaption,
  type TicketData,
} from "@/infrastructure/printing/ticket-layout";

const mm = (v: number) => `${v}mm`;
const LABEL_FONT =
  'ui-sans-serif, system-ui, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif';

/** Vector Code 128 of the load code, rendered on the server (`ticketCodeSvgs`). */
export type TicketCodes = { barcode: string };

/**
 * What the label shows. In the live preview (/tickets/nuevo) the load does not exist yet:
 * `loadCode` is null (no sequence number is reserved or guessed) and the Load ID line says
 * "se asigna al crear"; empty shop order / part number show a grey placeholder. The barcode area
 * then shows a SAMPLE code when given (`SAMPLE_LOAD_CODE`, faded and marked MUESTRA) or, with
 * `codes` null, a dashed box.
 */
export type TicketLabelData = Omit<TicketData, "loadCode"> & { loadCode: string | null };

/**
 * THE browser rendering of the physical ticket, drawn as it is read: landscape 150 × 100 mm
 * (`TICKET_VIEW_MM`; printing turns it onto the 100 × 150 mm portrait stock), shared by the ticket
 * page (what the browser prints) and the live preview while creating a load, so both are the
 * same component on the same geometry as the ZPL (`TICKET_MM`). Everything is sized in mm.
 * Client-safe on purpose: it never generates barcodes itself (bwip-js/node is server-only).
 */
export function TicketLabel({
  t,
  codes,
  className = "",
}: {
  t: TicketLabelData;
  codes: TicketCodes | null;
  className?: string;
}) {
  const text = (
    top: number,
    height: number,
    weight: number,
    content: string,
    placeholder = false,
  ) => (
    <div
      // Placeholder ink (grey) is only ever seen in the preview, never on a printed ticket.
      className={`absolute inset-x-0 overflow-hidden text-center leading-none whitespace-nowrap ${placeholder ? "text-ink-disabled" : "text-black"}`}
      style={{ top: mm(top), height: mm(height), fontSize: mm(height * 0.9), fontWeight: weight }}
      data-ticket-field
    >
      {content}
    </div>
  );
  // The barcode box spans the whole length: its SVG places the bars where the Zebra prints them.
  const band = (b: { top: number; height: number }) => ({
    top: mm(b.top),
    left: 0,
    width: mm(V.width),
    height: mm(b.height),
  });
  const pending = (label: string) => (
    <div
      className="flex h-full w-full flex-col items-center justify-center gap-[1mm] border-[0.6mm] border-dashed border-ink-disabled text-center leading-tight font-semibold text-ink-disabled"
      style={{ fontSize: mm(4) }}
    >
      <span>{label}</span>
      <span style={{ fontSize: mm(3.2) }}>se asigna al crear</span>
    </div>
  );
  // Preview with a sample code: same size and position as the real one, but faded and marked,
  // so nobody takes them for the load's code. Never on a ticket of an existing load.
  const sample = !t.loadCode && codes !== null;
  const codeArea = (style: CSSProperties, svg: string | undefined, label: string) =>
    !svg ? (
      <div className="absolute" style={style} data-ticket-field>
        {pending(label)}
      </div>
    ) : sample ? (
      <div className="absolute" style={style} data-ticket-field data-ticket-sample>
        <div
          aria-hidden
          className="h-full w-full opacity-25 [&>svg]:h-full [&>svg]:w-full"
          dangerouslySetInnerHTML={{ __html: svg }}
        />
        <div className="absolute inset-0 flex items-center justify-center">
          <span
            className="flex flex-col items-center rounded-[1mm] border-[0.5mm] border-ink-3 bg-white px-[3mm] py-[1.5mm] text-center leading-tight font-semibold text-ink-2"
            style={{ fontSize: mm(3.2) }}
          >
            <span className="tracking-wide" style={{ fontSize: mm(5) }}>
              MUESTRA
            </span>
            <span>{label} real se asigna al crear</span>
          </span>
        </div>
      </div>
    ) : (
      <div
        className="absolute [&>svg]:h-full [&>svg]:w-full"
        style={style}
        data-ticket-field
        dangerouslySetInnerHTML={{ __html: svg }}
      />
    );
  const so = t.shopOrderNumber.trim();
  const pn = t.partNumber.trim();
  const pnCaption = pn ? `PN ${pn}` : "PN —";
  const pnBand = fitBand(L.partNumber, pnCaption);
  return (
    <div
      className={`ticket-sheet relative shrink-0 overflow-hidden bg-white shadow-lg ring-1 ring-line ${className}`}
      // The label keeps its own type stack: the app's UI font (Inter) must never change the
      // printed physical ticket.
      style={{ width: mm(V.width), height: mm(V.height), fontFamily: LABEL_FONT }}
      aria-label={t.loadCode ? `Ticket ${t.loadCode}` : "Vista previa del ticket"}
    >
      {text(L.shopOrder.top, L.shopOrder.height, 700, so ? shopOrderCaption(so) : "SO —", !so)}
      {text(pnBand.top, pnBand.height, 800, pnCaption, !pn)}
      {codeArea(band(L.barcode), codes?.barcode, "Código de barras")}
      {text(L.loadId.top, L.loadId.height, 900, t.loadCode ?? "SE ASIGNA AL CREAR", !t.loadCode)}
    </div>
  );
}
