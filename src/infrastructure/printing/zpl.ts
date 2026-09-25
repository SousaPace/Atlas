import bwipjs from "bwip-js/node";
import { TICKET_MM, shopOrderCaption, type TicketData } from "./ticket-layout";

export type ZplOptions = { dpi: 203 | 300; darkness?: number };

const dotsPerMm = (dpi: 203 | 300) => (dpi === 300 ? 12 : 8);

/**
 * Field data must never contain ZPL control characters: a shop order typed as "^XA..." would
 * otherwise inject printer commands. Also strips control chars.
 */
export function zplSafe(text: string): string {
  return text.replace(/[\^~\u0000-\u001f\u007f]/g, " ").trim();
}

/** QR as a ^GFA bitmap: native ^BQ caps at ~26 mm, too small for floor scanning at distance. */
function qrGraphic(text: string, targetDots: number): { zpl: string; sizeDots: number } {
  // BWIPP default error correction for QR is M (15%): fine for a short id, keeps modules large.
  const [sym] = bwipjs.raw({ bcid: "qrcode", text }) as unknown as [
    { pixs: number[]; pixx: number; pixy: number },
  ];
  const n = sym.pixx;
  const m = Math.max(1, Math.floor(targetDots / n)); // dots per module
  const size = n * m;
  const bytesPerRow = Math.ceil(size / 8);
  let hex = "";
  for (let y = 0; y < size; y++) {
    const row = new Uint8Array(bytesPerRow);
    const my = Math.floor(y / m);
    for (let x = 0; x < size; x++) {
      if (sym.pixs[my * n + Math.floor(x / m)]) row[x >> 3] |= 0x80 >> (x & 7);
    }
    hex += Buffer.from(row).toString("hex").toUpperCase();
  }
  const total = bytesPerRow * size;
  return { zpl: `^GFA,${total},${total},${bytesPerRow},${hex}`, sizeDots: size };
}

function centeredText(y: number, heightDots: number, widthDots: number, text: string): string {
  return `^FO0,${y}^FB${widthDots},1,0,C,0^A0N,${heightDots},${heightDots}^FD${zplSafe(text)}^FS`;
}

/** Builds the full ZPL for one ticket. Pure: same input → same output. */
export function buildTicketZpl(t: TicketData, opts: ZplOptions = { dpi: 203 }): string {
  const d = dotsPerMm(opts.dpi);
  const L = TICKET_MM;
  const W = L.width * d;
  const mm = (v: number) => Math.round(v * d);

  const qr = qrGraphic(t.loadCode, mm(L.qr.size));
  const qrX = Math.round((W - qr.sizeDots) / 2);

  // Code 128 auto mode (^BC...,A): letters in subset B, digit runs in C. Worst case (all B):
  // 11 modules per char + start/check/stop (35). Longer derived codes (…-R1, RETURN-…) get a
  // thinner bar so quiet zones (>= 10 modules per side) always fit on the 100 mm stock.
  const modules = 11 * t.loadCode.length + 35;
  const usable = mm(L.width);
  const bw = Math.max(
    2,
    Math.min(10, Math.floor(mm(L.barcode.maxWidth) / modules), Math.floor(usable / (modules + 20))),
  );
  const bcX = Math.max(10 * bw, Math.round((W - modules * bw) / 2));

  return [
    "^XA",
    "^CI28", // UTF-8 (accents in names)
    `^PW${W}`,
    `^LL${L.length * d}`,
    "^LH0,0",
    `^MD${opts.darkness ?? 0}`,
    `^FO${qrX},${mm(L.qr.top)}${qr.zpl}^FS`,
    centeredText(
      mm(L.shopOrder.top),
      mm(L.shopOrder.height),
      W,
      shopOrderCaption(t.shopOrderNumber),
    ),
    centeredText(mm(L.partNumber.top), mm(L.partNumber.height), W, `PN ${t.partNumber}`),
    `^FO${bcX},${mm(L.barcode.top)}^BY${bw},3,${mm(L.barcode.height)}^BCN,${mm(L.barcode.height)},N,N,N,A^FD${zplSafe(t.loadCode)}^FS`,
    centeredText(mm(L.loadId.top), mm(L.loadId.height), W, t.loadCode),
    centeredText(
      mm(L.printedBy.top),
      mm(L.printedBy.height),
      W,
      `Impreso por ${t.printedBy} · ${t.printedAt}`,
    ),
    "^PQ1",
    "^XZ",
  ].join("\n");
}
