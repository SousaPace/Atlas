import { Readable } from "node:stream";
import ExcelJS from "exceljs";

/**
 * Reads bd_inicial_trazabilidad.xlsx (docs/DESIGN.md §12). Only this bootstrap step reads Excel;
 * ATLAS itself always works from PostgreSQL.
 *
 * The workbook is taken literally: no deduplication, no corrections. Unknown values stay null.
 */
export type SourcePart = {
  partNumber: string;
  steps: number | null;
  firstProcess: string | null;
  lastProcess: string | null;
  unmappedSteps: number | null;
  routeStatus: string | null;
};
export type SourceProcess = {
  processNo: string;
  description: string | null;
  department: number | null;
  isCore107: string | null;
  coreSourceOccurrences: number | null;
  routeUsageCount: number | null;
  mappingSource: string | null;
  status: string | null;
};
export type SourceStep = {
  row: number;
  partNumber: string;
  stepOrder: number | null;
  routingSeq: number | null;
  processNo: string;
  description: string | null;
  department: number | null;
  mappingStatus: string | null;
};
export type SourceValidation = {
  issueType: string;
  key: string;
  count: number | null;
  detail: string;
};
export type SourceCatalog = {
  parts: SourcePart[];
  processes: SourceProcess[];
  steps: SourceStep[];
  validation: SourceValidation[];
  /** Structural problems of the file itself (missing sheets/columns). */
  fileErrors: string[];
};

const SHEETS = {
  parts: [
    "part_number",
    "steps",
    "first_process",
    "last_process",
    "unmapped_steps",
    "route_status",
  ],
  processes: [
    "process_no",
    "description",
    "department",
    "is_core_107",
    "core_source_occurrences",
    "route_usage_count",
    "mapping_source",
    "status",
  ],
  routes: [
    "part_number",
    "step_order",
    "routing_seq",
    "process_no",
    "description",
    "department",
    "is_core_107",
    "mapping_status",
  ],
  validation: ["issue_type", "key", "count", "detail"],
} as const;

type Cell = string | number | null;

function cellValue(v: ExcelJS.CellValue): Cell {
  if (v === null || v === undefined) return null;
  if (typeof v === "number") return v;
  if (typeof v === "string") return v.trim() === "" ? null : v.trim();
  if (typeof v === "boolean") return v ? "TRUE" : "FALSE";
  if (v instanceof Date) return v.toISOString();
  if (typeof v === "object") {
    if ("result" in v) return cellValue(v.result as ExcelJS.CellValue);
    if ("richText" in v) return cellValue(v.richText.map((t) => t.text).join(""));
    if ("text" in v) return cellValue((v as { text: string }).text);
  }
  return String(v);
}

const str = (c: Cell) => (c === null ? null : String(c).trim() || null);
const int = (c: Cell) => {
  if (c === null) return null;
  const n = typeof c === "number" ? c : Number(c);
  return Number.isInteger(n) ? n : null;
};

type RawSheet = { row: number; values: Cell[] }[];

/**
 * Two readers, because real files come from different tools: the full loader handles most
 * files; workbooks with absolute part paths (openpyxl) only open with the streaming reader.
 */
async function readSheets(buffer: Buffer): Promise<RawSheet[]> {
  try {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buffer as unknown as ArrayBuffer);
    return wb.worksheets.map((ws) => {
      const rows: RawSheet = [];
      ws.eachRow({ includeEmpty: false }, (r, n) =>
        rows.push({ row: n, values: (r.values as ExcelJS.CellValue[]).map(cellValue) }),
      );
      return rows;
    });
  } catch {
    const reader = new ExcelJS.stream.xlsx.WorkbookReader(Readable.from(buffer), {
      sharedStrings: "cache",
      worksheets: "emit",
      hyperlinks: "ignore",
      styles: "ignore",
    });
    const sheets: RawSheet[] = [];
    for await (const ws of reader) {
      const rows: RawSheet = [];
      for await (const r of ws as AsyncIterable<ExcelJS.Row>)
        rows.push({ row: r.number, values: (r.values as ExcelJS.CellValue[]).map(cellValue) });
      sheets.push(rows);
    }
    return sheets;
  }
}

/** Sheets are identified by their HEADER columns, not by name or position. */
export async function readCatalogWorkbook(data: ArrayBuffer | Buffer): Promise<SourceCatalog> {
  const sheets = await readSheets(Buffer.from(data as ArrayBuffer));
  const fileErrors: string[] = [];

  const table = (name: keyof typeof SHEETS) => {
    const wanted = SHEETS[name];
    const found = sheets.filter((rows) => {
      const header = new Set((rows[0]?.values ?? []).map(str));
      return wanted.every((c) => header.has(c));
    });
    if (found.length !== 1) {
      fileErrors.push(
        found.length
          ? `Hay ${found.length} hojas con las columnas de "${name}".`
          : `No hay una hoja con las columnas de "${name}" (${wanted.join(", ")}).`,
      );
      return [] as { row: number; get: (col: string) => Cell }[];
    }
    const [head, ...body] = found[0];
    const index = new Map<string, number>();
    head.values.forEach((h, i) => str(h) && index.set(str(h)!, i));
    return body
      .filter((r) => r.values.some((v) => v !== null))
      .map((r) => ({ row: r.row, get: (col: string) => r.values[index.get(col) ?? -1] ?? null }));
  };

  const parts = table("parts").map((r) => ({
    partNumber: str(r.get("part_number")) ?? "",
    steps: int(r.get("steps")),
    firstProcess: str(r.get("first_process")),
    lastProcess: str(r.get("last_process")),
    unmappedSteps: int(r.get("unmapped_steps")),
    routeStatus: str(r.get("route_status")),
  }));
  const processes = table("processes").map((r) => ({
    processNo: str(r.get("process_no")) ?? "",
    description: str(r.get("description")),
    department: int(r.get("department")),
    isCore107: str(r.get("is_core_107")),
    coreSourceOccurrences: int(r.get("core_source_occurrences")),
    routeUsageCount: int(r.get("route_usage_count")),
    mappingSource: str(r.get("mapping_source")),
    status: str(r.get("status")),
  }));
  const steps = table("routes").map((r) => ({
    row: r.row,
    partNumber: str(r.get("part_number")) ?? "",
    stepOrder: int(r.get("step_order")),
    routingSeq: int(r.get("routing_seq")),
    processNo: str(r.get("process_no")) ?? "",
    description: str(r.get("description")),
    department: int(r.get("department")),
    mappingStatus: str(r.get("mapping_status")),
  }));
  const validation = table("validation").map((r) => ({
    issueType: str(r.get("issue_type")) ?? "",
    key: str(r.get("key")) ?? "",
    count: int(r.get("count")),
    detail: str(r.get("detail")) ?? "",
  }));
  return { parts, processes, steps, validation, fileErrors };
}
