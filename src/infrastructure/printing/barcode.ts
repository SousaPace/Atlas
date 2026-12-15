import bwipjs from "bwip-js/node";
import { barcodeModuleDots } from "./ticket-layout";

/** One bar of the symbol: offset and width along the label length, in printer dots. */
export type Bar = { at: number; width: number };

/**
 * Code 128 of `text` laid out along a `lengthDots` long label: bwip-js picks the subsets
 * (B for letters, C for digit pairs) and the bars are centered with the widest module that keeps
 * the quiet zones. The ZPL draws exactly these bars and the browser preview draws the same ones,
 * so screen and paper cannot drift apart.
 */
export function code128Bars(
  text: string,
  lengthDots: number,
): { bars: Bar[]; moduleDots: number; start: number; end: number } {
  const [sym] = bwipjs.raw({ bcid: "code128", text }) as unknown as [{ sbs: number[] }];
  const modules = sym.sbs.reduce((a, b) => a + b, 0);
  const moduleDots = barcodeModuleDots(modules, lengthDots);
  const start = Math.round((lengthDots - modules * moduleDots) / 2);
  const bars: Bar[] = [];
  let at = start;
  sym.sbs.forEach((w, i) => {
    if (i % 2 === 0) bars.push({ at, width: w * moduleDots }); // even = bar, odd = space
    at += w * moduleDots;
  });
  return { bars, moduleDots, start, end: at };
}
