import ExcelJS from "exceljs";

export type Column<T> = {
  header: string;
  width?: number;
  value: (row: T) => string | number | null;
  /** Excel number format for numeric columns, e.g. "#,##0". */
  numFmt?: string;
};

/** One table inside a sheet. */
export type Block<T = unknown> = {
  title?: string;
  columns: Column<T>[];
  rows: T[];
  /** Printed instead of the header when there are no rows. */
  empty?: string;
};

export type SheetSpec = {
  name: string;
  title: string;
  /** Context printed above the tables (who, when, filters). */
  meta: [string, string][];
  blocks: Block[];
};

export type BookSpec = { fileName: string; sheets: SheetSpec[] };

/** Single-table export (one sheet, one table with filter and frozen header). */
export type ExportSheet<T> = {
  fileName: string;
  sheet: string;
  title: string;
  meta: [string, string][];
  columns: Column<T>[];
  rows: T[];
};

/** Erases the row type so tables of different rows can share a sheet. */
export const block = <T>(b: Block<T>): Block => b as unknown as Block;

const DATA_LABEL = () =>
  process.env.DATA_MODE === "REAL" ? "Reales" : "SIMULADOS (MOCK) — no usar para decisiones reales";

function addSheet(wb: ExcelJS.Workbook, s: SheetSpec) {
  const ws = wb.addWorksheet(s.name.replace(/[*?:\\/[\]]/g, " ").slice(0, 31));
  ws.addRow([s.title]).font = { bold: true, size: 14 };
  for (const [k, v] of [...s.meta, ["Datos", DATA_LABEL()] as [string, string]]) {
    ws.addRow([k, v]).getCell(1).font = { bold: true };
  }
  const widths: number[] = [];
  const single = s.blocks.length === 1 && !s.blocks[0].title;
  let header: ExcelJS.Row | null = null;
  for (const b of s.blocks) {
    ws.addRow([]);
    if (b.title) ws.addRow([b.title]).font = { bold: true, size: 12 };
    if (!b.rows.length && b.empty) {
      ws.addRow([b.empty]).font = { italic: true };
      continue;
    }
    header = ws.addRow(b.columns.map((c) => c.header));
    header.font = { bold: true };
    header.eachCell((c) => {
      c.border = { bottom: { style: "medium" } };
    });
    for (const row of b.rows) {
      const r = ws.addRow(b.columns.map((c) => c.value(row)));
      b.columns.forEach((c, i) => {
        if (c.numFmt) r.getCell(i + 1).numFmt = c.numFmt;
      });
    }
    b.columns.forEach((c, i) => {
      const w = c.width ?? Math.min(60, Math.max(10, c.header.length + 2));
      widths[i] = Math.max(widths[i] ?? 0, w);
    });
  }
  widths.forEach((w, i) => (ws.getColumn(i + 1).width = w));
  if (single && header) {
    ws.views = [{ state: "frozen", ySplit: header.number }];
    ws.autoFilter = {
      from: { row: header.number, column: 1 },
      to: { row: header.number, column: s.blocks[0].columns.length },
    };
  }
}

/**
 * Excel exports mirror what the screen shows (same data, same labels); they never compute
 * anything the screen does not. Simulated data is labelled as such on every sheet.
 */
export async function buildBook(book: BookSpec): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = "ATLAS";
  for (const s of book.sheets) addSheet(wb, s);
  return Buffer.from(await wb.xlsx.writeBuffer());
}

export function singleSheet<T>(e: ExportSheet<T>): BookSpec {
  return {
    fileName: e.fileName,
    sheets: [
      {
        name: e.sheet,
        title: e.title,
        meta: e.meta,
        blocks: [block({ columns: e.columns, rows: e.rows })],
      },
    ],
  };
}

export const buildXlsx = <T>(e: ExportSheet<T>) => buildBook(singleSheet(e));

export async function xlsxResponse<T>(e: ExportSheet<T> | BookSpec): Promise<Response> {
  const book = "sheets" in e ? e : singleSheet(e);
  const body = new Uint8Array(await buildBook(book));
  const name = `${book.fileName}.xlsx`;
  return new Response(body, {
    headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="${name.replace(/[^\w.-]/g, "_")}"; filename*=UTF-8''${encodeURIComponent(name)}`,
      "Cache-Control": "no-store",
    },
  });
}
