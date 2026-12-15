import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ticketCodeSvgs } from "@/infrastructure/printing/svg";
import { SAMPLE_LOAD_CODE } from "@/infrastructure/printing/ticket-layout";
import { TicketLabel } from "./ticket-label";

const SRC = path.resolve(import.meta.dirname, "..");
const data = {
  shopOrderNumber: "5001",
  partNumber: "AL-4471-A",
  printedBy: "Carlos Ruiz",
  printedAt: "09/12/2026, 10:30",
};

const printed = renderToStaticMarkup(
  createElement(TicketLabel, {
    t: { ...data, loadCode: "LOAD-000123" },
    codes: ticketCodeSvgs("LOAD-000123"),
  }),
);
const preview = renderToStaticMarkup(
  createElement(TicketLabel, { t: { ...data, loadCode: null }, codes: null }),
);

const samplePreview = renderToStaticMarkup(
  createElement(TicketLabel, {
    t: { ...data, loadCode: null },
    codes: ticketCodeSvgs(SAMPLE_LOAD_CODE),
  }),
);

/** Position and size of every ticket field, in document order. */
const geometry = (html: string) =>
  [...html.matchAll(/<div[^>]*style="([^"]*)"[^>]*data-ticket-field/g)].map((m) => m[1]);

describe("ticket preview vs printed ticket", () => {
  it("draw every field at the same position, size and weight", () => {
    const g = geometry(printed);
    expect(g).toHaveLength(4); // SO, PN, Code 128, Load ID
    expect(geometry(preview)).toEqual(g);
    expect(geometry(samplePreview)).toEqual(g);
  });

  it("show the same shop order and part number; no QR and no printer line", () => {
    for (const text of ["SO 5001", "PN AL-4471-A"]) {
      expect(printed).toContain(text);
      expect(preview).toContain(text);
    }
    for (const html of [printed, preview, samplePreview]) {
      expect(html).not.toContain("Impreso por");
      expect(html).not.toMatch(/\bQR\b/);
    }
  });

  it("is landscape 150 × 100 mm and the barcode spans the whole length", () => {
    expect(printed).toMatch(/class="ticket-sheet[^"]*"[^>]*style="width:150mm;height:100mm/);
    const [, , barcode] = geometry(printed);
    expect(barcode).toContain("left:0;width:150mm");
  });

  it("sample Code 128 in the preview: exact box, faded, marked MUESTRA, no load code text", () => {
    expect(samplePreview.match(/data-ticket-sample/g)).toHaveLength(1);
    expect(samplePreview.match(/>MUESTRA</g)).toHaveLength(1);
    expect(samplePreview.match(/<svg/g)).toHaveLength(1);
    expect(samplePreview).toContain("SE ASIGNA AL CREAR");
    expect(samplePreview).not.toContain(SAMPLE_LOAD_CODE);
    // the ticket of a real load never shows the sample marks
    expect(printed).not.toContain("MUESTRA");
    expect(printed).not.toContain("data-ticket-sample");
  });

  it("the sample code never reaches the ZPL or the ticket page", () => {
    for (const f of [
      "infrastructure/printing/zpl.ts",
      "app/tickets/[code]/page.tsx",
      "app/api/tickets/[code]/zpl/route.ts",
      "application/tickets.ts",
    ]) {
      expect(readFileSync(path.join(SRC, f), "utf8")).not.toMatch(/SAMPLE_LOAD_CODE|LOAD-000000/);
    }
  });

  it("preview never invents a load code: code areas say it is assigned on create", () => {
    expect(preview).not.toContain("<svg");
    expect(preview).not.toMatch(/LOAD-\d/);
    expect(preview.match(/se asigna al crear/gi)).toHaveLength(2); // Code 128, Load ID
  });

  it("both screens render this component, and the layout lives only in TICKET_MM", () => {
    const read = (p: string) => readFileSync(path.join(SRC, p), "utf8");
    for (const screen of ["app/tickets/[code]/page.tsx", "app/tickets/nuevo/ticket-preview.tsx"]) {
      expect(read(screen)).toContain('from "@/ui/ticket-label"');
    }
    // No second drawing of the ticket: only these files may read the layout constants.
    const allowed = new Set([
      "infrastructure/printing/ticket-layout.ts",
      "infrastructure/printing/zpl.ts",
      "infrastructure/printing/svg.ts", // bar geometry on the label length, same as the ZPL
      "ui/ticket-label.tsx",
      "ui/label-print-slot.tsx", // OLY-011: scales the label and moves it whole, draws nothing
      "app/demo/impresion-etiqueta/print-demo.tsx", // OLY-011: label length ÷ speed, draws nothing
    ]);
    const files = (dir: string): string[] =>
      readdirSync(dir).flatMap((f) => {
        const p = path.join(dir, f);
        if (statSync(p).isDirectory()) return f === "generated" ? [] : files(p);
        return /\.tsx?$/.test(f) && !f.endsWith(".test.ts") ? [p] : [];
      });
    const users = files(SRC)
      .filter((p) => /TICKET_(VIEW_)?MM/.test(readFileSync(p, "utf8")))
      .map((p) => path.relative(SRC, p).split(path.sep).join("/"));
    expect(new Set(users)).toEqual(allowed);
  });
});
