import bwipjs from "bwip-js/node";

/** Vector QR / Code 128 for the browser preview and browser printing (scales without blur). */
export function qrSvg(text: string): string {
  // BWIPP default error correction for QR is M.
  return bwipjs.toSVG({ bcid: "qrcode", text, scale: 4 });
}

export function code128Svg(text: string): string {
  return bwipjs.toSVG({ bcid: "code128", text, scale: 3, height: 20, includetext: false });
}
