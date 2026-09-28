import { MAX_ROUTE_STEPS } from "@/domain/load/create";
import type { SourceCatalog } from "./source";

/**
 * Turns the source workbook into the catalog ATLAS should hold, WITHOUT cleaning it:
 * every route row is kept in step_order (duplicates included), unknown data stays null, and
 * everything that needs a human decision is reported as DATA REVIEW (docs/DESIGN.md §12).
 */
export type IssueLevel = "ERROR" | "WARNING" | "DATA_REVIEW";
export type Issue = {
  level: IssueLevel;
  code: string;
  sheet: string;
  key: string;
  detail: string;
};

export type DesiredProcess = {
  code: string;
  name: string | null;
  department: number | null;
  reviewStatus: "OK" | "REVIEW";
  notes: string[];
  sourceMetadata: Record<string, unknown>;
};
export type DesiredStep = {
  order: number;
  processCode: string;
  routingSeq: number;
  /** BR-05: the step whose routing_seq is 900 requires Quality. */
  requiresQualitySeal: boolean;
  /** BR-45: operational vs system cannot be told from the files → REVIEW_REQUIRED. */
  stepClass: "REVIEW_REQUIRED";
};
export type DesiredProduct = {
  partNumber: string;
  reviewStatus: "OK" | "REVIEW";
  notes: string[];
  steps: DesiredStep[];
};
export type Analysis = {
  products: DesiredProduct[];
  processes: DesiredProcess[];
  issues: Issue[];
};

export const QUALITY_ROUTING_SEQ = 900;
const PN_RE = /^[A-Z0-9][A-Z0-9._\-/]{0,59}$/;
const PROCESS_RE = /^[A-Z0-9][A-Z0-9-]{0,19}$/;

export function analyzeCatalog(src: SourceCatalog): Analysis {
  const issues: Issue[] = src.fileErrors.map((detail) => ({
    level: "ERROR",
    code: "FILE_STRUCTURE",
    sheet: "*",
    key: "*",
    detail,
  }));
  const issue = (level: IssueLevel, code: string, sheet: string, key: string, detail: string) =>
    issues.push({ level, code, sheet, key, detail });

  // ── processes ──
  const processes = new Map<string, DesiredProcess>();
  for (const p of src.processes) {
    if (!PROCESS_RE.test(p.processNo)) {
      issue(
        "ERROR",
        "INVALID_PROCESS_CODE",
        "processes",
        p.processNo || "(vacío)",
        "Código de proceso inválido.",
      );
      continue;
    }
    if (processes.has(p.processNo)) {
      issue(
        "ERROR",
        "DUPLICATE_PROCESS",
        "processes",
        p.processNo,
        "process_no repetido en la hoja processes.",
      );
      continue;
    }
    const notes: string[] = [];
    if (!p.description) notes.push("Sin descripción en la fuente (D4).");
    if (p.department === null) notes.push("Sin departamento en la fuente (D4).");
    if (p.status && p.status !== "OK") notes.push(`Estado en la fuente: ${p.status}.`);
    processes.set(p.processNo, {
      code: p.processNo,
      name: p.description,
      department: p.department,
      reviewStatus: notes.length ? "REVIEW" : "OK",
      notes,
      // D10: kept for audit only; never drives behavior.
      sourceMetadata: {
        is_core_107: p.isCore107,
        core_source_occurrences: p.coreSourceOccurrences,
        mapping_source: p.mappingSource,
        source_status: p.status,
      },
    });
    if (notes.length)
      issue("DATA_REVIEW", "PROCESS_INCOMPLETE", "processes", p.processNo, notes.join(" "));
  }
  for (const v of src.validation.filter((x) => x.issueType === "DUPLICATE_CORE_SOURCE")) {
    const p = processes.get(v.key);
    const note = `Aparece ${v.count ?? "varias"} veces entre las celdas coloreadas (core_source_107).`;
    if (p) {
      p.notes.push(note);
      p.reviewStatus = "REVIEW";
    }
    issue("DATA_REVIEW", "DUPLICATE_CORE_SOURCE", "core_source_107", v.key, note);
  }

  // ── products and routes ──
  const partsByPn = new Map<string, (typeof src.parts)[number]>();
  for (const p of src.parts) {
    if (!PN_RE.test(p.partNumber)) {
      issue(
        "ERROR",
        "INVALID_PART_NUMBER",
        "parts",
        p.partNumber || "(vacío)",
        "Número de parte inválido.",
      );
      continue;
    }
    if (partsByPn.has(p.partNumber)) {
      issue(
        "ERROR",
        "DUPLICATE_PART_NUMBER",
        "parts",
        p.partNumber,
        "PN repetido en la hoja parts.",
      );
      continue;
    }
    partsByPn.set(p.partNumber, p);
  }
  const stepsByPn = new Map<string, typeof src.steps>();
  for (const st of src.steps) {
    if (!partsByPn.has(st.partNumber)) {
      issue(
        "ERROR",
        "ROUTE_WITHOUT_PART",
        "routes",
        st.partNumber,
        `Fila ${st.row}: PN que no está en parts.`,
      );
      continue;
    }
    if (st.stepOrder === null || st.routingSeq === null) {
      issue(
        "ERROR",
        "STEP_INCOMPLETE",
        "routes",
        st.partNumber,
        `Fila ${st.row}: falta step_order o routing_seq.`,
      );
      continue;
    }
    if (!processes.has(st.processNo)) {
      issue(
        "ERROR",
        "UNKNOWN_PROCESS",
        "routes",
        st.partNumber,
        `Fila ${st.row}: el proceso ${st.processNo} no está en processes.`,
      );
      continue;
    }
    const p = processes.get(st.processNo)!;
    if ((st.description ?? null) !== p.name || (st.department ?? null) !== p.department)
      issue(
        "WARNING",
        "STEP_PROCESS_MISMATCH",
        "routes",
        st.partNumber,
        `Fila ${st.row}: descripción/departamento distintos a processes para ${st.processNo}.`,
      );
    stepsByPn.set(st.partNumber, [...(stepsByPn.get(st.partNumber) ?? []), st]);
  }

  const discrepancies = new Map<string, string[]>();
  for (const v of src.validation.filter((x) => x.issueType === "SOURCE_DISCREPANCY"))
    discrepancies.set(v.key, [...(discrepancies.get(v.key) ?? []), v.detail]);

  const products: DesiredProduct[] = [];
  for (const [pn, part] of partsByPn) {
    const raw = [...(stepsByPn.get(pn) ?? [])].sort((a, b) => a.stepOrder! - b.stepOrder!);
    const notes: string[] = [];
    if (!raw.length) {
      notes.push("Sin ruta en la fuente.");
      issue("DATA_REVIEW", "PART_WITHOUT_ROUTE", "parts", pn, "PN sin pasos en routes.");
    }
    const orders = raw.map((s) => s.stepOrder!);
    if (orders.some((o, i) => o !== i + 1)) {
      issue(
        "ERROR",
        "STEP_ORDER_GAP",
        "routes",
        pn,
        `step_order no es 1..n: ${orders.join(", ")}.`,
      );
      continue;
    }
    if (raw.length > MAX_ROUTE_STEPS) {
      issue(
        "ERROR",
        "ROUTE_TOO_LONG",
        "routes",
        pn,
        `${raw.length} pasos (límite técnico ${MAX_ROUTE_STEPS}).`,
      );
      continue;
    }
    // B4/D6/D7: nothing is deduplicated; suspicious patterns are only reported.
    const seen = new Map<string, number[]>();
    for (const s of raw) {
      const k = `${s.routingSeq}|${s.processNo}`;
      seen.set(k, [...(seen.get(k) ?? []), s.stepOrder!]);
    }
    for (const [k, at] of seen)
      if (at.length > 1) {
        const [seq, proc] = k.split("|");
        notes.push(
          `Paso repetido: routing_seq ${seq} ${proc} en los pasos ${at.join(", ")} (se conservan todos).`,
        );
      }
    const bySeq = new Map<number, string[]>();
    for (const s of raw)
      bySeq.set(s.routingSeq!, [
        ...(bySeq.get(s.routingSeq!) ?? []),
        `${s.stepOrder}:${s.processNo}`,
      ]);
    for (const [seq, list] of bySeq) {
      const procs = new Set(list.map((x) => x.split(":")[1]));
      if (procs.size > 1)
        notes.push(`routing_seq ${seq} compartido por operaciones distintas (${list.join(", ")}).`);
    }
    if (raw.some((s, i) => i > 0 && s.routingSeq! < raw[i - 1].routingSeq!))
      notes.push("routing_seq disminuye a lo largo de step_order.");
    const q = raw.filter((s) => s.routingSeq === QUALITY_ROUTING_SEQ);
    if (raw.length && !q.length)
      notes.push("Sin paso routing_seq 900: ningún paso pedirá Calidad.");
    if (q.length > 1) notes.push(`${q.length} pasos con routing_seq 900: cada uno pedirá Calidad.`);
    if (q.length && raw[raw.length - 1].routingSeq !== QUALITY_ROUTING_SEQ)
      notes.push("El paso routing_seq 900 no es el último.");
    const incomplete = [
      ...new Set(
        raw
          .filter((s) => processes.get(s.processNo)!.reviewStatus === "REVIEW")
          .map((s) => s.processNo),
      ),
    ];
    if (incomplete.length)
      notes.push(`Operaciones sin descripción/departamento: ${incomplete.join(", ")}.`);
    for (const d of discrepancies.get(pn) ?? [])
      notes.push(`Discrepancia de fuente (Sheet1 vs Sheet4): ${d}`);
    if (part.routeStatus && part.routeStatus !== "READY" && !notes.length)
      notes.push(`Estado en la fuente: ${part.routeStatus}.`);
    // parts summary vs routes (the file's own consistency)
    const expected = [raw.length, raw[0]?.processNo ?? null, raw.at(-1)?.processNo ?? null];
    const got = [part.steps, part.firstProcess, part.lastProcess];
    if (expected.some((v, i) => v !== got[i]))
      issue(
        "WARNING",
        "PART_SUMMARY_MISMATCH",
        "parts",
        pn,
        `parts dice ${JSON.stringify(got)}; routes da ${JSON.stringify(expected)}.`,
      );

    for (const n of notes) issue("DATA_REVIEW", "ROUTE_REVIEW", "routes", pn, n);
    products.push({
      partNumber: pn,
      reviewStatus: notes.length ? "REVIEW" : "OK",
      notes,
      steps: raw.map((s) => ({
        order: s.stepOrder!,
        processCode: s.processNo,
        routingSeq: s.routingSeq!,
        requiresQualitySeal: s.routingSeq === QUALITY_ROUTING_SEQ,
        stepClass: "REVIEW_REQUIRED",
      })),
    });
  }

  // Cross-check the workbook's own validation sheet against what was found.
  const unmapped = src.validation
    .filter((v) => v.issueType === "UNMAPPED_PROCESS")
    .map((v) => v.key);
  const incompleteCodes = [...processes.values()]
    .filter((p) => !p.name || p.department === null)
    .map((p) => p.code);
  const a = new Set(unmapped);
  const b = new Set(incompleteCodes);
  if (a.size !== b.size || [...a].some((x) => !b.has(x)))
    issue(
      "WARNING",
      "VALIDATION_SHEET_MISMATCH",
      "validation",
      "UNMAPPED_PROCESS",
      `validation lista ${a.size}; sin datos en processes: ${b.size}.`,
    );

  return { products, processes: [...processes.values()], issues };
}
