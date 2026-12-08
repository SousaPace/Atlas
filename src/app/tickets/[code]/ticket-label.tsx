import {
  TICKET_MM as L,
  shopOrderCaption,
  type TicketData,
} from "@/infrastructure/printing/ticket-layout";
import { code128Svg, qrSvg } from "@/infrastructure/printing/svg";

const mm = (v: number) => `${v}mm`;
const LABEL_FONT =
  'ui-sans-serif, system-ui, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif';

/**
 * Browser rendering of the physical ticket, same geometry as the ZPL (100 × 150 mm portrait).
 * Everything is sized in millimetres so print output matches the label stock.
 */
export function TicketLabel({ t }: { t: TicketData }) {
  const barcode = code128Svg(t.loadCode).replace("<svg ", '<svg preserveAspectRatio="none" ');
  const text = (top: number, height: number, weight: number, content: string) => (
    <div
      className="absolute inset-x-0 overflow-hidden text-center leading-none whitespace-nowrap text-black"
      style={{ top: mm(top), height: mm(height), fontSize: mm(height * 0.9), fontWeight: weight }}
    >
      {content}
    </div>
  );
  return (
    <div
      className="ticket-sheet relative overflow-hidden bg-white shadow-lg ring-1 ring-line"
      // The label keeps its own type stack: the app's UI font (Inter) must never change the
      // printed physical ticket.
      style={{ width: mm(L.width), height: mm(L.length), fontFamily: LABEL_FONT }}
      aria-label={`Ticket ${t.loadCode}`}
    >
      <div
        className="absolute [&>svg]:h-full [&>svg]:w-full"
        style={{
          top: mm(L.qr.top),
          left: mm((L.width - L.qr.size) / 2),
          width: mm(L.qr.size),
          height: mm(L.qr.size),
        }}
        dangerouslySetInnerHTML={{ __html: qrSvg(t.loadCode) }}
      />
      {text(L.shopOrder.top, L.shopOrder.height, 800, shopOrderCaption(t.shopOrderNumber))}
      {text(L.partNumber.top, L.partNumber.height, 700, `PN ${t.partNumber}`)}
      <div
        className="absolute [&>svg]:h-full [&>svg]:w-full"
        style={{
          top: mm(L.barcode.top),
          left: mm((L.width - L.barcode.maxWidth) / 2),
          width: mm(L.barcode.maxWidth),
          height: mm(L.barcode.height),
        }}
        dangerouslySetInnerHTML={{ __html: barcode }}
      />
      {text(L.loadId.top, L.loadId.height, 900, t.loadCode)}
      {text(
        L.printedBy.top,
        L.printedBy.height,
        400,
        `Impreso por ${t.printedBy} · ${t.printedAt}`,
      )}
    </div>
  );
}
