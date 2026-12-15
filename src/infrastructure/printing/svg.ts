import { TICKET_MM } from "./ticket-layout";
import { code128Bars } from "./barcode";

/** Dots per mm of the 203 dpi Zebra: the preview uses the same bar geometry it prints. */
const DOTS_PER_MM = 8;

/**
 * Code 128 for the browser preview and browser printing: the same bars as the ZPL, in a viewBox
 * that spans the whole label length, so stretched over the barcode box they land where the
 * Zebra prints them.
 */
export function code128Svg(text: string): string {
  const length = TICKET_MM.length * DOTS_PER_MM;
  const rects = code128Bars(text, length)
    .bars.map((b) => `<rect x="${b.at}" y="0" width="${b.width}" height="1"/>`)
    .join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${length} 1" preserveAspectRatio="none" shape-rendering="crispEdges"><g fill="#000">${rects}</g></svg>`;
}

/** The ticket's code, ready for `TicketLabel` (src/ui/ticket-label.tsx). */
export function ticketCodeSvgs(loadCode: string): { barcode: string } {
  return { barcode: code128Svg(loadCode) };
}
