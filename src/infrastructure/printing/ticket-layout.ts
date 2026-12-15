/**
 * Physical ticket layout, shared by the ZPL generator and the browser preview so both print
 * the same thing. The stock is 100 mm wide × 150 mm long, fed in portrait (the ZT410 prints at
 * most 104 mm wide; on 2026-12-15 it reported PRINT WIDTH 800 dots and a calibrated LABEL LENGTH
 * of 1241 dots = 4 × 6 in labels plus gap).
 *
 * The content is LANDSCAPE: it reads along the 150 mm length, so the label is read turned 90°.
 * Every `top`/`height` below is in that landscape view (150 wide × 100 tall, top = the label's
 * right edge as it leaves the printer).
 *
 * The Code 128 is the main element and as large as fits: it spans the whole length (minus its
 * quiet zones) and most of the height. It carries ONLY the load code. No QR (removed 2026-12-15).
 * Only SO, PN, the barcode and the load id are printed: no quantity, description, station or
 * printer name.
 */
export const TICKET_MM = {
  width: 100, // across the print head
  length: 150, // along the feed
  // 2026-12-15 test print: the load id was clipped at the bottom edge and SO had room above,
  // so everything moved 2.5 mm up. Then PN got more presence and SO less (the longest PN,
  // 16 chars, still fits on one line).
  shopOrder: { top: 0.5, height: 7 },
  // maxChars: "PN " + the longest PN in the catalog (16 chars, 2026-12-15) at full size.
  partNumber: { top: 9, height: 13.5, maxChars: 19 },
  barcode: { top: 24.5, height: 56 },
  loadId: { top: 83.5, height: 11 },
} as const;

/**
 * A text line's band, shrunk (and kept centered in its band) when the text is longer than the
 * band's `maxChars`, so a longer value than any seen so far gets smaller letters instead of
 * being cut. Used by both the ZPL and the preview.
 */
export function fitBand(
  band: { top: number; height: number; maxChars?: number },
  text: string,
): { top: number; height: number } {
  const scale = band.maxChars ? Math.min(1, band.maxChars / text.length) : 1;
  const height = band.height * scale;
  return { top: band.top + (band.height - height) / 2, height };
}

/** The label as it is read (landscape): 150 mm wide × 100 mm tall. */
export const TICKET_VIEW_MM = { width: TICKET_MM.length, height: TICKET_MM.width } as const;

/**
 * Code 128 module width in printer dots: the widest that leaves >= 10-module quiet zones on each
 * side of the 150 mm length. `modules` = total bar + space width of the symbol.
 */
export function barcodeModuleDots(modules: number, lengthDots: number): number {
  return Math.max(1, Math.min(10, Math.floor(lengthDots / (modules + 20))));
}

/**
 * Print speed (inches per second) used ONLY to time the on-screen print animation: label length
 * ÷ speed. ASSUMED: the ZPL sends no ^PR, so the Zebra uses the speed stored in it, which has not
 * been read from the printer yet (105SLPlus: 2–12 ips at 203 dpi, 2–8 at 300). Change it here.
 */
export const PRINT_SPEED_IPS = 6;

/** Time for `copies` labels to come out at `ips`, in ms. */
export function labelFeedMs(ips = PRINT_SPEED_IPS, copies = 1): number {
  return Math.round(((TICKET_MM.length / 25.4) * copies * 1000) / ips);
}

/**
 * Load code drawn as SAMPLE QR / Code 128 where the ticket is seen before its load exists
 * (preview in /tickets/nuevo, print demo). Sequences start at 1, so it can never be a real load.
 * Never printed, never sent as ZPL, never stored.
 */
export const SAMPLE_LOAD_CODE = "LOAD-000000";

export type TicketData = {
  loadCode: string;
  shopOrderNumber: string;
  partNumber: string;
  // Not drawn on the label since 2026-12-15 (only SO, PN, barcode and load id are).
  printedBy: string;
  printedAt: string; // already formatted in plant time zone
};

/** "SO 5001", but never "SO SO-5001". */
export function shopOrderCaption(number: string): string {
  return /^SO\b/i.test(number) ? number : `SO ${number}`;
}
