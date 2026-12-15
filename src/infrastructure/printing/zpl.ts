import { code128Bars } from "./barcode";
import { TICKET_MM, fitBand, shopOrderCaption, type TicketData } from "./ticket-layout";

export type ZplOptions = { dpi: 203 | 300; darkness?: number };

const dotsPerMm = (dpi: 203 | 300) => (dpi === 300 ? 12 : 8);

/**
 * Field data must never contain ZPL control characters: a shop order typed as "^XA..." would
 * otherwise inject printer commands. Also strips control chars.
 */
export function zplSafe(text: string): string {
  return text.replace(/[\^~\u0000-\u001f\u007f]/g, " ").trim();
}

/**
 * Builds the full ZPL for one ticket. Pure: same input → same output.
 *
 * The stock is fed in portrait (^PW = 100 mm, ^LL = 150 mm) but everything is drawn rotated 90°
 * (font orientation R), so it reads along the length. A landscape band `top`..`top + height`
 * (mm from the top of the view) is the label's x range `W - (top + height)`..`W - top`.
 */
export function buildTicketZpl(t: TicketData, opts: ZplOptions = { dpi: 203 }): string {
  const d = dotsPerMm(opts.dpi);
  const L = TICKET_MM;
  const W = L.width * d;
  const len = L.length * d;
  const mm = (v: number) => Math.round(v * d);
  const bandX = (b: { top: number; height: number }) => W - mm(b.top + b.height);

  // One line centered along the whole length; ^FB width runs along the (rotated) text.
  const text = (band: { top: number; height: number; maxChars?: number }, value: string) => {
    const safe = zplSafe(value);
    const b = fitBand(band, safe);
    const h = mm(b.height);
    return `^FO${bandX(b)},0^A0R,${h},${h}^FB${len},1,0,C,0^FD${safe}^FS`;
  };

  // Code 128 drawn bar by bar (^GB): exactly the bars of the preview. Each bar spans the band's
  // height across the label and its width along the length.
  const barH = mm(L.barcode.height);
  const bars = code128Bars(zplSafe(t.loadCode), len).bars.map(
    (b) => `^FO${bandX(L.barcode)},${b.at}^GB${barH},${b.width},${b.width}^FS`,
  );

  return [
    "^XA",
    "^CI28", // UTF-8 (accents in names)
    `^PW${W}`,
    `^LL${len}`,
    "^LH0,0",
    `^MD${opts.darkness ?? 0}`,
    text(L.shopOrder, shopOrderCaption(t.shopOrderNumber)),
    text(L.partNumber, `PN ${t.partNumber}`),
    ...bars,
    text(L.loadId, t.loadCode),
    "^PQ1",
    "^XZ",
  ].join("\n");
}
