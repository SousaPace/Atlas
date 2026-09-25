/**
 * Physical ticket layout, shared by the ZPL generator and the browser preview so both print
 * the same thing. Portrait 100 mm wide × 150 mm long: the Zebra 105SLPlus prints at most
 * 104 mm wide, so a 15×10 cm label is fed in portrait.
 *
 * Priorities (industrial legibility): QR very large on top, Code 128 very large at the bottom.
 * The codes carry ONLY the load code. Quantity, description and station are intentionally absent.
 */
export const TICKET_MM = {
  width: 100,
  length: 150,
  margin: 4,
  qr: { top: 4, size: 64 },
  shopOrder: { top: 71, height: 9 },
  partNumber: { top: 82, height: 7 },
  // 80 mm leaves >= 10-module quiet zones on each side (Code 128 spec) on 100 mm stock.
  barcode: { top: 92, height: 30, maxWidth: 80 },
  loadId: { top: 124, height: 8 },
  printedBy: { top: 137, height: 3.5 },
} as const;

export type TicketData = {
  loadCode: string;
  shopOrderNumber: string;
  partNumber: string;
  printedBy: string;
  printedAt: string; // already formatted in plant time zone
};

/** "SO 5001", but never "SO SO-5001". */
export function shopOrderCaption(number: string): string {
  return /^SO\b/i.test(number) ? number : `SO ${number}`;
}
