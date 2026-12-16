import { currentInventory, inventoryEvolution } from "@/application/queries/stats/inventory";
import { getLossStats } from "@/application/queries/stats/losses";
import { getPhysicalStats } from "@/application/queries/stats/physical";
import { getProcessStats } from "@/application/queries/stats/processes";
import { getProductionStats } from "@/application/queries/stats/production";
import { getQualityStats } from "@/application/queries/stats/quality";
import type { StatsScope } from "@/application/queries/stats/scope";
import { getShipmentStats } from "@/application/queries/stats/shipments";
import { getStatsSummary, type StatsSummary } from "@/application/queries/stats/summary";
import { getUserStats } from "@/application/queries/stats/users";
import { displayLoadCode } from "@/domain/ids";
import type { ScheduleSource } from "@/domain/shifts";
import { ROLE_LABELS } from "@/domain/states";
import {
  GRAIN_LABELS,
  PRESET_LABELS,
  STATS_TABS,
  TAB_LABELS,
  type StatsFilters,
} from "@/domain/stats/filters";
import type { PrismaClient } from "@/generated/prisma/client";
import {
  block,
  type Block,
  type BookSpec,
  type Column,
  type SheetSpec,
} from "@/infrastructure/export/xlsx";
import { formatDateTime, formatMinutes, formatMoney, formatQty } from "@/ui/format";
import type { StatNote } from "@/ui/stats";
import { FILTERS_BY_TAB, FILTER_LABELS, SUMMARY_NOTES, TAB_NOTES, type FilterKey } from "./notes";

/**
 * Statistics → Excel with a section selector (docs/DESIGN.md §13). Same queries, filters,
 * labels and notes as the screen: one sheet per chosen section (+ executive summary and the
 * DATA GAP / pending-rule notes, so no number travels without its caveats). Empty = unknown.
 */

export const EXPORT_SECTIONS = ["resumen", ...STATS_TABS] as const;
export type ExportSection = (typeof EXPORT_SECTIONS)[number];
export const SECTION_LABELS: Record<ExportSection, string> = {
  resumen: "Resumen ejecutivo",
  ...TAB_LABELS,
};

/** Selected sections from the query (`s=…`, repeatable); unknown values are ignored. */
export function parseSections(raw: string | string[] | undefined): ExportSection[] {
  const asked = new Set(Array.isArray(raw) ? raw : raw ? [raw] : []);
  return EXPORT_SECTIONS.filter((s) => asked.has(s));
}

type Loaders = {
  produccion: Awaited<ReturnType<typeof getProductionStats>>;
  inventario: {
    cur: Awaited<ReturnType<typeof currentInventory>>;
    evo: Awaited<ReturnType<typeof inventoryEvolution>>;
  };
  perdidas: Awaited<ReturnType<typeof getLossStats>>;
  procesos: Awaited<ReturnType<typeof getProcessStats>>;
  calidad: Awaited<ReturnType<typeof getQualityStats>>;
  embarques: Awaited<ReturnType<typeof getShipmentStats>>;
  "inventario-fisico": Awaited<ReturnType<typeof getPhysicalStats>>;
  usuarios: Awaited<ReturnType<typeof getUserStats>>;
};
export type StatsExportData = { resumen?: StatsSummary } & Partial<Loaders>;

export async function loadStatsExport(
  db: PrismaClient,
  sections: ExportSection[],
  scope: StatsScope,
  schedule: ScheduleSource,
): Promise<StatsExportData> {
  const want = new Set(sections);
  const d: StatsExportData = {};
  // Sequential on purpose: each query is heavy and the export is not latency-sensitive.
  if (want.has("resumen")) d.resumen = await getStatsSummary(db, scope, schedule);
  if (want.has("produccion")) d.produccion = await getProductionStats(db, scope, schedule);
  if (want.has("inventario"))
    d.inventario = {
      cur: await currentInventory(db, scope),
      evo: await inventoryEvolution(db, scope),
    };
  if (want.has("perdidas")) d.perdidas = await getLossStats(db, scope);
  if (want.has("procesos")) d.procesos = await getProcessStats(db, scope);
  if (want.has("calidad")) d.calidad = await getQualityStats(db, scope);
  if (want.has("embarques")) d.embarques = await getShipmentStats(db, scope);
  if (want.has("inventario-fisico")) d["inventario-fisico"] = await getPhysicalStats(db, scope);
  if (want.has("usuarios")) d.usuarios = await getUserStats(db, scope);
  return d;
}

// ───────────── formats (numbers stay numbers; Excel formats them) ─────────────

const N = "#,##0";
const MONEY = '"$"#,##0.00';
const PCT = '0.0" %"';
const q = formatQty;
const money = (n: number) => `$${formatMoney(n)}`;
const pctText = (n: number | null) => (n === null ? "—" : `${n.toLocaleString("es-MX")} %`);
const mins = (n: number | null) => (n === null ? "—" : formatMinutes(Math.round(n)));
const hours = (n: number | null) => (n === null ? "—" : `${n.toLocaleString("es-MX")} h`);
const valueNote = (base: string, unpriced: number) =>
  unpriced > 0 ? `incompleto: ${q(unpriced)} pzs sin precio` : base;
const roundOrNull = (n: number | null) => (n === null ? null : Math.round(n));

type Kpi = { label: string; value: string; detail?: string };
const kpis = (rows: Kpi[], title = "Indicadores"): Block =>
  block<Kpi>({
    title,
    rows,
    columns: [
      { header: "Indicador", width: 30, value: (k) => k.label },
      { header: "Valor", width: 18, value: (k) => k.value },
      { header: "Detalle", width: 60, value: (k) => k.detail ?? null },
    ],
  });
function table<T>(
  title: string,
  rows: T[],
  columns: Column<T>[],
  empty = "Sin datos en el periodo.",
) {
  return block<T>({ title, rows, columns, empty });
}
const periodCol = <T extends { label: string; partial?: boolean }>(): Column<T> => ({
  header: "Periodo",
  width: 16,
  value: (r) => `${r.label}${r.partial ? " (parcial)" : ""}`,
});

// ───────────── sections (same order, titles and labels as sections.tsx) ─────────────

function summaryBlocks(s: StatsSummary): Block[] {
  const t = s.production.target;
  return [
    kpis([
      {
        label: "Producción",
        value: `${q(s.production.pieces)} pzs`,
        detail:
          t.kind === "OK"
            ? `Meta ${pctText(t.pct)} (${q(t.produced)} / ${q(t.target)})${t.composite ? " · compuesta" : ""}`
            : "Sin meta aplicable",
      },
      {
        label: "Inventario actual",
        value: `${q(s.inventory.pieces)} pzs`,
        detail: `${money(s.inventory.value)} · ${valueNote("a precio de hoy", s.inventory.unpricedPieces)}`,
      },
      {
        label: "Pérdidas",
        value: `${q(s.losses.countPieces + s.losses.scrapPieces)} pzs`,
        detail: `conteo ${q(s.losses.countPieces)} · scrap ${q(s.losses.scrapPieces)} · ${money(s.losses.value)}${s.losses.unpricedPieces ? ` (+${q(s.losses.unpricedPieces)} pzs sin precio)` : ""}`,
      },
      {
        label: "HOLD activos",
        value: q(s.holds.active),
        detail: `${q(s.holds.created)} creados en el periodo`,
      },
      {
        label: "Embarcado",
        value: `${q(s.shipments.pieces)} pzs`,
        detail: `${money(s.shipments.value)} precio congelado`,
      },
      {
        label: "Precisión inventario",
        value: s.physical ? pctText(s.physical.accuracy) : "—",
        detail: s.physical
          ? `${s.physical.campaigns} campaña(s) cerrada(s)`
          : "Sin campañas cerradas en el periodo",
      },
      {
        label: "Validaciones",
        value: pctText(s.validations.pct),
        detail: `${q(s.validations.pending)} pendientes`,
      },
    ]),
  ];
}

function productionBlocks(d: Loaders["produccion"]): Block[] {
  const t = d.target;
  return [
    kpis([
      {
        label: "Piezas producidas",
        value: q(d.totals.pieces),
        detail: `${q(d.totals.loads)} cargas a almacén`,
      },
      {
        label: "Cumplimiento de meta",
        value: t.kind === "OK" ? pctText(t.pct) : "—",
        detail:
          t.kind === "OK"
            ? `${q(t.produced)} de ${q(t.target)} pzs${t.composite ? " · meta compuesta (suma de metas específicas)" : ""}`
            : t.reason,
      },
      {
        label: "Valor producido",
        value: money(d.totals.value),
        detail: valueNote("precio de la fecha de entrada", d.totals.unpricedPieces),
      },
    ]),
    table("Tendencia de producción", d.series, [
      periodCol(),
      { header: "Piezas", numFmt: N, value: (r) => r.pieces },
      { header: "Meta", numFmt: N, value: (r) => r.target },
    ]),
    table("Producción por número de parte", d.byPn, [
      { header: "PN", width: 16, value: (r) => r.pn },
      { header: "Descripción", width: 30, value: (r) => r.description || null },
      { header: "Piezas", numFmt: N, value: (r) => r.pieces },
      { header: "Cargas", numFmt: N, value: (r) => r.loads },
    ]),
    table("Producción por proceso (pasos completados)", d.byProcess, [
      { header: "Proceso", width: 28, value: (r) => `${r.code} ${r.name}` },
      { header: "Piezas", numFmt: N, value: (r) => r.pieces },
      { header: "De retrabajo", numFmt: N, value: (r) => r.reworkPieces },
      { header: "Pasos", numFmt: N, value: (r) => r.steps },
      { header: "Meta", numFmt: N, value: (r) => r.target },
      { header: "Cumplimiento", numFmt: PCT, value: (r) => r.pct },
    ]),
  ];
}

function inventoryBlocks({ cur, evo }: Loaders["inventario"]): Block[] {
  return [
    kpis([
      {
        label: "Inventario total",
        value: `${q(cur.totals.pieces)} pzs`,
        detail: `${q(cur.totals.loads)} cargas`,
      },
      ...cur.byStage.map((s) => ({
        label: s.label,
        value: `${q(s.pieces)} pzs`,
        detail: `${q(s.loads)} cargas · ${money(s.value)}`,
      })),
      {
        label: "Valor del inventario",
        value: money(cur.totals.value),
        detail: valueNote("a precio de hoy", cur.totals.unpricedPieces),
      },
    ]),
    table("Evolución histórica del inventario (al cierre de cada periodo)", evo, [
      { header: "Periodo", width: 16, value: (r) => r.label },
      { header: "Producción", numFmt: N, value: (r) => r.PRODUCTION },
      { header: "Por entrar a almacén", numFmt: N, value: (r) => r.PRE_WAREHOUSE },
      { header: "Almacén", numFmt: N, value: (r) => r.WAREHOUSE },
      { header: "Total", numFmt: N, value: (r) => r.pieces },
      { header: "Valor", numFmt: MONEY, width: 14, value: (r) => r.value },
    ]),
    table(
      "Inventario por número de parte",
      cur.byPn,
      [
        { header: "PN", width: 16, value: (r) => r.pn },
        { header: "Producción", numFmt: N, value: (r) => r.PRODUCTION },
        { header: "Por entrar a almacén", numFmt: N, value: (r) => r.PRE_WAREHOUSE },
        { header: "Almacén", numFmt: N, value: (r) => r.WAREHOUSE },
        { header: "Total", numFmt: N, value: (r) => r.pieces },
        { header: "Valor", numFmt: MONEY, width: 14, value: (r) => r.value },
      ],
      "Sin inventario.",
    ),
    table(
      "Inventario por proceso (WIP en producción)",
      cur.byProcess,
      [
        { header: "Proceso", width: 28, value: (r) => `${r.code} ${r.name}` },
        { header: "Piezas", numFmt: N, value: (r) => r.pieces },
        { header: "Cargas", numFmt: N, value: (r) => r.loads },
      ],
      "Sin material en producción.",
    ),
  ];
}

function lossBlocks(d: Loaders["perdidas"]): Block[] {
  type Split = { countPieces: number; scrapPieces: number; countValue: number; scrapValue: number };
  const split = <T extends Split>(): Column<T>[] => [
    { header: "Pérdida conteo", numFmt: N, value: (r) => r.countPieces },
    { header: "Scrap", numFmt: N, value: (r) => r.scrapPieces },
    { header: "Valor", numFmt: MONEY, width: 14, value: (r) => r.countValue + r.scrapValue },
  ];
  const reasons = (title: string, rows: { label: string; pieces: number; count: number }[]) =>
    table(title, rows, [
      { header: "Motivo", width: 30, value: (r) => r.label },
      { header: "Piezas", numFmt: N, value: (r) => r.pieces },
      { header: "Registros", numFmt: N, value: (r) => r.count },
    ]);
  return [
    kpis([
      {
        label: "Piezas perdidas (conteo)",
        value: q(d.totals.countPieces),
        detail: `${d.events.count} registros · ${money(d.totals.countValue)}`,
      },
      {
        label: "Scrap",
        value: q(d.totals.scrapPieces),
        detail: `${d.events.scrap} registros · ${money(d.totals.scrapValue)}`,
      },
      {
        label: "Valor perdido total",
        value: money(d.totals.countValue + d.totals.scrapValue),
        detail: valueNote("precio vigente en la fecha de cada evento", d.totals.unpricedPieces),
      },
      {
        label: "Aumentos aprobados",
        value: q(d.increases.pieces),
        detail: `${d.increases.count} aprobaciones (no se restan)`,
      },
    ]),
    table("Pérdidas por periodo", d.series, [
      periodCol(),
      { header: "Pérdida conteo", numFmt: N, value: (r) => r.countPieces },
      { header: "Scrap", numFmt: N, value: (r) => r.scrapPieces },
    ]),
    table("Por número de parte", d.byPn, [
      { header: "PN", width: 16, value: (r) => r.key },
      ...split(),
    ]),
    table("Por proceso", d.byProcess, [
      { header: "Proceso / lugar", width: 28, value: (r) => r.key },
      ...split(),
    ]),
    table("Por carga (top 25)", d.byLoad, [
      { header: "Carga", width: 18, value: (r) => r.key },
      ...split(),
    ]),
    reasons("Motivos · pérdida de conteo", d.countReasons),
    reasons("Motivos · scrap", d.scrapReasons),
  ];
}

function processBlocks(d: Loaders["procesos"]): Block[] {
  return [
    kpis([
      { label: "Pasos completados", value: q(d.totals.steps) },
      {
        label: "Tiempo promedio por paso",
        value: mins(d.totals.avgMinutes),
        detail: "llegada → completado",
      },
      { label: "Pasos sobre la meta", value: pctText(d.totals.overTargetPct) },
      {
        label: "Tiempo total de carga",
        value: d.leadTime.notApplicable ? "—" : mins(d.leadTime.avgMinutes),
        detail: d.leadTime.notApplicable
          ? "no aplica con filtro de proceso"
          : `mediana ${mins(d.leadTime.medianMinutes)} · ${d.leadTime.loads} cargas`,
      },
      {
        label: "WIP (cargas)",
        value: q(d.wip.reduce((a, w) => a + w.loads, 0)),
        detail: `${q(d.wip.reduce((a, w) => a + w.pieces, 0))} pzs en proceso`,
      },
      { label: "Cargas detenidas", value: q(d.stopped.length), detail: "ahora (BR-34)" },
    ]),
    table("Tiempo real vs objetivo por proceso (minutos)", d.byProcess, [
      { header: "Proceso", width: 28, value: (r) => `${r.code} ${r.name}` },
      { header: "Pasos", numFmt: N, value: (r) => r.steps },
      { header: "Promedio (min)", numFmt: N, value: (r) => roundOrNull(r.avgMinutes) },
      { header: "Mediana (min)", numFmt: N, value: (r) => roundOrNull(r.medianMinutes) },
      { header: "Meta (min)", numFmt: N, value: (r) => roundOrNull(r.targetMinutes) },
      { header: "Sobre meta", numFmt: PCT, value: (r) => r.overTargetPct },
    ]),
    table(
      "Procesos con mayor retraso",
      d.delays,
      [
        { header: "Proceso", width: 28, value: (r) => `${r.code} ${r.name}` },
        { header: "Sobre meta", numFmt: PCT, value: (r) => r.overTargetPct },
        { header: "Pasos sobre meta", numFmt: N, value: (r) => r.overTarget },
        { header: "Exceso prom. (min)", numFmt: N, value: (r) => roundOrNull(r.avgExcessMinutes) },
      ],
      "Ningún paso excedió su meta.",
    ),
    table(
      "WIP y cargas por proceso (ahora)",
      d.wip,
      [
        { header: "Proceso", width: 28, value: (r) => `${r.code} ${r.name}` },
        { header: "Cargas", numFmt: N, value: (r) => r.loads },
        { header: "Piezas", numFmt: N, value: (r) => r.pieces },
        { header: "Esperando mover", numFmt: N, value: (r) => r.waiting },
        { header: "Detenidas", numFmt: N, value: (r) => r.stopped },
      ],
      "Sin material en producción.",
    ),
    table(
      "Cargas detenidas (ahora)",
      d.stopped,
      [
        { header: "Carga", width: 18, value: (r) => displayLoadCode(r.code, r.revision) },
        { header: "PN", width: 16, value: (r) => r.pn },
        { header: "Proceso", width: 24, value: (r) => r.process },
        { header: "Minutos aquí", numFmt: N, value: (r) => roundOrNull(r.minutesHere) },
        { header: "Meta (min)", numFmt: N, value: (r) => roundOrNull(r.target) },
        { header: "Motivo", width: 40, value: (r) => r.reasons.join(" · ") },
      ],
      "Ninguna carga detenida.",
    ),
  ];
}

const HOLD_RESOLUTION: Record<string, string> = {
  OPEN: "Abierto",
  RELEASED: "Liberado",
  SCRAP: "Resuelto a scrap",
  RETURN_RESTOCK: "Devolución a inventario",
  RETURN_REWORK: "Devolución a retrabajo",
};
const RETURN_REASON: Record<string, string> = {
  RMA: "RMA",
  PHYSICAL_EXCHANGE: "Intercambio físico",
  OTHER: "Otro",
};
const RETURN_RESOLUTION: Record<string, string> = {
  PENDING: "Pendiente",
  SCRAP: "Scrap",
  RESTOCK: "A inventario",
  REWORK: "Retrabajo",
};

function qualityBlocks(d: Loaders["calidad"]): Block[] {
  const { holds, reworks } = d;
  const tally = (title: string, rows: { key: string; count: number; pieces: number }[]) =>
    table(title, rows, [
      { header: "", width: 28, value: (r) => r.key },
      { header: "Retrabajos", numFmt: N, value: (r) => r.count },
      { header: "Piezas", numFmt: N, value: (r) => r.pieces },
    ]);
  return [
    kpis(
      [
        { label: "HOLD activos", value: q(holds.active.length), detail: "ahora" },
        { label: "HOLD creados", value: q(holds.created), detail: "en el periodo" },
        {
          label: "Tiempo promedio en HOLD",
          value: hours(holds.released.avgHours),
          detail: `${holds.released.count} liberados · máx ${hours(holds.released.maxHours)}`,
        },
      ],
      "HOLD",
    ),
    table("Motivos más frecuentes (HOLD)", holds.reasons, [
      { header: "Motivo", width: 30, value: (r) => r.label },
      { header: "HOLD", numFmt: N, value: (r) => r.count },
      { header: "Piezas", numFmt: N, value: (r) => r.pieces },
    ]),
    table("Dónde se generan los HOLD", holds.byPlace, [
      { header: "Dónde", width: 28, value: (r) => r.place },
      { header: "HOLD", numFmt: N, value: (r) => r.count },
    ]),
    table("Resolución de HOLD", holds.byResolution, [
      {
        header: "Resolución",
        width: 28,
        value: (r) => HOLD_RESOLUTION[r.resolution] ?? r.resolution,
      },
      { header: "HOLD", numFmt: N, value: (r) => r.count },
    ]),
    table(
      "HOLD activos",
      holds.active,
      [
        { header: "Carga", width: 18, value: (r) => displayLoadCode(r.code, r.revision) },
        { header: "PN", width: 16, value: (r) => r.pn },
        { header: "Dónde", width: 24, value: (r) => r.place },
        { header: "Motivo", width: 30, value: (r) => r.reason },
        { header: "Piezas", numFmt: N, value: (r) => r.quantity },
        { header: "Horas en HOLD", numFmt: "#,##0.0", value: (r) => r.hours },
      ],
      "Ningún HOLD abierto.",
    ),
    kpis(
      [
        {
          label: "Retrabajos",
          value: q(reworks.count),
          detail: `${reworks.partial} parciales · ${reworks.administrative} administrativos`,
        },
        { label: "Piezas a retrabajo", value: q(reworks.pieces) },
        {
          label: "% de producción a retrabajo",
          value: pctText(reworks.pctOfProduction),
          detail:
            reworks.produced === null
              ? "no aplica con filtro de proceso"
              : `sobre ${q(reworks.produced)} pzs producidas (BR-35)`,
        },
      ],
      "Retrabajo",
    ),
    tally("Retrabajo por número de parte", reworks.byPn),
    tally("Retrabajo por proceso al que regresa", reworks.byReturnProcess),
    tally("Dónde se detectó", reworks.byDetectedAt),
    table("Motivos de retrabajo", reworks.reasons, [
      { header: "Motivo", width: 30, value: (r) => r.label },
      { header: "Piezas", numFmt: N, value: (r) => r.pieces },
      { header: "Registros", numFmt: N, value: (r) => r.count },
    ]),
  ];
}

function shipmentBlocks(d: Loaders["embarques"]): Block[] {
  return [
    kpis([
      {
        label: "Piezas embarcadas",
        value: q(d.totals.pieces),
        detail: `${q(d.totals.shipments)} embarques`,
      },
      {
        label: "Valor embarcado",
        value: money(d.totals.value),
        detail: "precio congelado del embarque",
      },
      {
        label: "Producción del periodo",
        value: q(d.totals.produced),
        detail: "entradas a almacén (BR-32)",
      },
      { label: "Stock en almacén", value: q(d.totals.warehouseStock), detail: "ahora" },
      { label: "Devoluciones", value: q(d.returns.pieces), detail: `${d.returns.count} registros` },
      { label: "Valor devuelto", value: money(d.returns.value), detail: "precio del embarque" },
    ]),
    table("Producción vs embarques", d.series, [
      periodCol(),
      { header: "Producción", numFmt: N, value: (r) => r.produced },
      { header: "Embarcado", numFmt: N, value: (r) => r.shipped },
      { header: "Embarques", numFmt: N, value: (r) => r.shipments },
    ]),
    table("Vendido vs stock por número de parte", d.byPn, [
      { header: "PN", width: 16, value: (r) => r.pn },
      { header: "Embarcado", numFmt: N, value: (r) => r.shipped },
      { header: "Valor", numFmt: MONEY, width: 14, value: (r) => r.value },
      { header: "Stock almacén", numFmt: N, value: (r) => r.stock },
    ]),
    table(
      "Devoluciones por motivo",
      d.returns.byReason,
      [
        { header: "Motivo", width: 24, value: (r) => RETURN_REASON[r.key] ?? r.key },
        { header: "Devoluciones", numFmt: N, value: (r) => r.count },
      ],
      "Sin devoluciones.",
    ),
    table(
      "Devoluciones por disposición",
      d.returns.byResolution,
      [
        { header: "Disposición", width: 24, value: (r) => RETURN_RESOLUTION[r.key] ?? r.key },
        { header: "Devoluciones", numFmt: N, value: (r) => r.count },
      ],
      "Sin devoluciones.",
    ),
  ];
}

function physicalBlocks(d: Loaders["inventario-fisico"]): Block[] {
  const t = d.total;
  return [
    kpis([
      {
        label: "Inventory Accuracy",
        value: t ? pctText(t.accuracy) : "—",
        detail: `${d.campaigns.length} campaña(s) cerrada(s)`,
      },
      {
        label: "Diferencia sistema vs físico",
        value: t ? `${t.netDiffPieces > 0 ? "+" : ""}${q(t.netDiffPieces)} pzs` : "—",
        detail: t
          ? t.unpricedDiffLines
            ? `${money(t.netDiffValue)} · incompleto: ${t.unpricedDiffLines} líneas sin precio`
            : `${money(t.netDiffValue)} al precio del corte`
          : undefined,
      },
      {
        label: "Faltantes",
        value: t ? q(t.missingPieces) : "—",
        detail: t ? `${t.missingLines} líneas` : undefined,
      },
      {
        label: "Sobrantes",
        value: t ? q(t.surplusPieces) : "—",
        detail: t ? `${t.surplusLines} líneas` : undefined,
      },
      { label: "Duplicados", value: t ? q(t.duplicates) : "—", detail: "líneas con doble captura" },
      {
        label: "Errores de localización",
        value: t ? q(t.wrongLocation) : "—",
        detail: "contadas fuera de su lugar",
      },
    ]),
    table(
      "Evolución de la precisión por campaña",
      d.campaigns,
      [
        { header: "Campaña", width: 28, value: (r) => r.name },
        { header: "Precisión", numFmt: PCT, value: (r) => r.accuracy },
        { header: "Líneas", numFmt: N, value: (r) => r.lines },
        { header: "Diferencia", numFmt: N, value: (r) => r.netDiffPieces },
        { header: "Valor", numFmt: MONEY, width: 14, value: (r) => r.netDiffValue },
      ],
      "Sin campañas cerradas en el periodo (amplía el rango para ver la evolución).",
    ),
    table(
      "Precisión por localización (peor primero)",
      d.byLocation,
      [
        { header: "Localización", width: 24, value: (r) => `${r.code} ${r.name}` },
        { header: "Precisión", numFmt: PCT, value: (r) => r.accuracy },
        { header: "Líneas", numFmt: N, value: (r) => r.lines },
        { header: "Faltantes", numFmt: N, value: (r) => r.missingLines },
        { header: "Sobrantes", numFmt: N, value: (r) => r.surplusLines },
        { header: "Duplicados", numFmt: N, value: (r) => r.duplicates },
        { header: "Error de loc.", numFmt: N, value: (r) => r.wrongLocation },
        { header: "Diferencia", numFmt: N, value: (r) => r.netDiffPieces },
      ],
      "Sin campañas cerradas en el periodo.",
    ),
  ];
}

function userBlocks(d: Loaders["usuarios"]): Block[] {
  const c = d.compliance;
  return [
    kpis([
      {
        label: "Cumplimiento de validaciones",
        value: pctText(c.pct),
        detail: `${q(c.done)} de ${q(c.required)} requeridas`,
      },
      { label: "Validaciones pendientes", value: q(c.pending) },
      { label: "Usuarios con actividad", value: q(d.users.length) },
    ]),
    table(
      "Acciones pendientes por rol (ahora)",
      d.pending,
      [
        { header: "Acción", width: 34, value: (r) => r.label },
        {
          header: "Rol",
          width: 28,
          value: (r) => r.roles.map((x) => ROLE_LABELS[x]).join(" / ") || "Sin rol definido",
        },
        { header: "Cargas", numFmt: N, value: (r) => r.loads },
      ],
      "Sin acciones pendientes.",
    ),
    table("Validaciones realizadas por rol", d.byRole, [
      {
        header: "Rol al momento",
        width: 34,
        value: (r) =>
          `${ROLE_LABELS[r.role]}${r.legacy ? ` (${q(r.legacy)} previas: rol actual)` : ""}`,
      },
      { header: "Sellos CC", numFmt: N, value: (r) => r.cycleSeals },
      { header: "Sellos Calidad", numFmt: N, value: (r) => r.qualitySeals },
      { header: "Usuarios", numFmt: N, value: (r) => r.users },
    ]),
    table("Cumplimiento de validaciones por proceso", c.byProcess, [
      { header: "Proceso", width: 28, value: (r) => `${r.code} ${r.name}` },
      { header: "Requeridas", numFmt: N, value: (r) => r.required },
      { header: "Realizadas", numFmt: N, value: (r) => r.done },
      { header: "Cumplimiento", numFmt: PCT, value: (r) => r.pct },
    ]),
    table("Actividad por usuario", d.users, [
      { header: "Usuario", width: 28, value: (r) => `${r.name} (${r.username})` },
      { header: "Rol", width: 20, value: (r) => ROLE_LABELS[r.role] },
      { header: "Cargas creadas", numFmt: N, value: (r) => r.created },
      { header: "Sellos CC", numFmt: N, value: (r) => r.cycleSeals },
      { header: "Sellos Calidad", numFmt: N, value: (r) => r.qualitySeals },
      { header: "Movimientos", numFmt: N, value: (r) => r.moves },
      { header: "Entradas almacén", numFmt: N, value: (r) => r.warehouse },
      { header: "HOLD", numFmt: N, value: (r) => r.holds },
      { header: "Cantidad", numFmt: N, value: (r) => r.quantity },
      { header: "Scrap", numFmt: N, value: (r) => r.scrap },
      { header: "Conteos inv.", numFmt: N, value: (r) => r.inventoryCounts },
      { header: "Eventos", numFmt: N, value: (r) => r.total },
    ]),
  ];
}

// ───────────── workbook ─────────────

const NOTE_TAG: Record<StatNote["kind"], string> = {
  DATA_GAP: "DATA GAP",
  BR: "BUSINESS RULE REQUIRED",
  INFO: "Cómo se calcula",
};

function periodText(f: StatsFilters) {
  return `${PRESET_LABELS[f.preset]}: ${f.fromDate} a ${f.toDate} (agrupado por ${GRAIN_LABELS[f.grain].toLowerCase()})`;
}

export function statsBook(
  f: StatsFilters,
  unknown: string[],
  sections: ExportSection[],
  data: StatsExportData,
  by: string,
  now = new Date(),
): BookSpec {
  const active: [FilterKey, string | null][] = [
    ["pn", f.pn],
    ["proc", f.process],
    ["turno", f.shift],
    ["loc", f.location],
    ["usr", f.user],
  ];
  const baseMeta: [string, string][] = [
    ["Periodo", periodText(f)],
    ...active
      .filter(([, v]) => v)
      .map(([k, v]) => [FILTER_LABELS[k], v as string] as [string, string]),
    ...[
      ...f.notices,
      ...unknown.map((u) => `${u} no existe: las métricas que usan ese filtro quedan vacías.`),
    ].map((n) => ["Aviso", n] as [string, string]),
    ["Exportado", `${formatDateTime(now)} por ${by}`],
  ];
  const sheets: SheetSpec[] = [];
  const notes: (StatNote & { section: string })[] = [];
  for (const s of sections) {
    let blocks: Block[] | null = null;
    if (s === "resumen" && data.resumen) blocks = summaryBlocks(data.resumen);
    if (s === "produccion" && data.produccion) blocks = productionBlocks(data.produccion);
    if (s === "inventario" && data.inventario) blocks = inventoryBlocks(data.inventario);
    if (s === "perdidas" && data.perdidas) blocks = lossBlocks(data.perdidas);
    if (s === "procesos" && data.procesos) blocks = processBlocks(data.procesos);
    if (s === "calidad" && data.calidad) blocks = qualityBlocks(data.calidad);
    if (s === "embarques" && data.embarques) blocks = shipmentBlocks(data.embarques);
    if (s === "inventario-fisico" && data["inventario-fisico"])
      blocks = physicalBlocks(data["inventario-fisico"]);
    if (s === "usuarios" && data.usuarios) blocks = userBlocks(data.usuarios);
    if (!blocks) continue;
    const meta = [...baseMeta];
    if (s !== "resumen") {
      const applicable = FILTERS_BY_TAB[s];
      const ignored = active.filter(([k, v]) => v && !applicable.includes(k));
      if (ignored.length)
        meta.splice(meta.length - 1, 0, [
          "No aplica a esta sección",
          ignored.map(([k, v]) => `${FILTER_LABELS[k]} ${v}`).join(", "),
        ]);
    }
    sheets.push({
      name: SECTION_LABELS[s],
      title: `Estadísticas · ${SECTION_LABELS[s]}`,
      meta,
      blocks,
    });
    for (const n of s === "resumen" ? SUMMARY_NOTES : TAB_NOTES[s])
      notes.push({ ...n, section: SECTION_LABELS[s] });
  }
  if (notes.length)
    sheets.push({
      name: "Notas",
      title: "Cómo se calcula · DATA GAP · reglas pendientes",
      meta: [["Exportado", `${formatDateTime(now)} por ${by}`]],
      blocks: [
        block({
          columns: [
            { header: "Sección", width: 18, value: (n: (typeof notes)[number]) => n.section },
            { header: "Tipo", width: 24, value: (n) => NOTE_TAG[n.kind] },
            { header: "Id", width: 8, value: (n) => n.id ?? null },
            { header: "Tema", width: 34, value: (n) => n.title },
            { header: "Detalle", width: 100, value: (n) => n.body },
          ],
          rows: notes,
        }),
      ],
    });
  return { fileName: `estadisticas-${f.fromDate}_${f.toDate}`, sheets };
}
