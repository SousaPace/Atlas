import type { ReconciliationView } from "@/application/inventory";
import type {
  ActivityItem,
  LoadDetail,
  LoadRow,
  TimelineItem,
  getInventory,
} from "@/application/queries/admin";
import { displayLoadCode } from "@/domain/ids";
import { ROLE_LABELS, type Role } from "@/domain/states";
import { block, type BookSpec, type ExportSheet } from "@/infrastructure/export/xlsx";
import { describeEvent } from "./event-text";
import { formatDateTime } from "./format";
import { FLAG_LABELS, LINE_STATUS_LABELS } from "./reconciliation-labels";
import { DISPLAY_STATUS_LABELS } from "./status-labels";

/**
 * Excel exports (docs/DESIGN.md §13). Each one is the table of a screen, with the same labels;
 * nothing is computed here that the screen does not show. Empty cell = unknown (never 0).
 */

const exported = (by: string, now: Date): [string, string] => [
  "Exportado",
  `${formatDateTime(now)} por ${by}`,
];

/** "Historial (inmutable)" of the load detail, oldest first. */
export function loadHistoryExport(
  d: LoadDetail,
  by: string,
  now = new Date(),
): ExportSheet<TimelineItem> {
  return {
    fileName: `historial-${d.code}`,
    sheet: "Historial",
    title: `Historial de ${d.displayCode}`,
    meta: [["Número de parte", d.partNumber], ["Shop Order", d.shopOrder], exported(by, now)],
    columns: [
      { header: "Fecha", width: 18, value: (e) => formatDateTime(e.at) },
      { header: "Evento", width: 28, value: (e) => describeEvent(e.type, e.payload).title },
      { header: "Detalle", width: 70, value: (e) => describeEvent(e.type, e.payload).detail },
      { header: "Usuario", width: 22, value: (e) => e.actor },
      {
        header: "Rol",
        width: 18,
        value: (e) => (e.actorRole ? ROLE_LABELS[e.actorRole as Role] : null),
      },
      { header: "Versión", width: 9, value: (e) => e.version },
    ],
    rows: d.timeline,
  };
}

type Line = ReconciliationView["lines"][number];

/** Global reconciliation of a physical inventory campaign. */
export function reconciliationExport(
  view: ReconciliationView,
  by: string,
  now = new Date(),
): ExportSheet<Line> {
  return {
    fileName: `inventario-fisico-${view.campaign.name}`,
    sheet: "Conciliación",
    title: `Inventario físico · ${view.campaign.name}`,
    meta: [exported(by, now)],
    columns: [
      { header: "Carga", width: 18, value: (l) => l.code },
      { header: "PN", width: 16, value: (l) => l.partNumber },
      { header: "Sistema (corte)", width: 14, numFmt: "#,##0", value: (l) => l.systemQty },
      {
        header: "Capturas",
        width: 40,
        value: (l) =>
          l.counts.map((c) => `${c.location} ${c.countedQty} (${c.countedBy})`).join("; ") || null,
      },
      { header: "Físico", width: 10, numFmt: "#,##0", value: (l) => l.countedQty },
      { header: "Diferencia", width: 11, numFmt: "+#,##0;-#,##0;0", value: (l) => l.diff },
      // Empty when the price is unknown (D9): never shown as $0.
      { header: "Valor diferencia", width: 15, numFmt: "#,##0.00", value: (l) => l.valueDiff },
      { header: "Estado", width: 20, value: (l) => LINE_STATUS_LABELS[l.status] },
      {
        header: "Alertas",
        width: 34,
        value: (l) => l.flags.map((f) => FLAG_LABELS[f]).join("; ") || null,
      },
      {
        header: "Localización esperada",
        width: 18,
        value: (l) => l.expectedLocationIds.join(", ") || null,
      },
      {
        header: "Localización contada",
        width: 18,
        value: (l) => l.countedLocationIds.join(", ") || null,
      },
      {
        header: "Conciliación",
        width: 40,
        value: (l) =>
          l.resolution
            ? `${l.resolution.physicalQty} pzs · ${l.resolution.note} · ${l.resolution.by} · ${formatDateTime(l.resolution.at)}`
            : null,
      },
    ],
    rows: view.lines,
  };
}

type Inventory = Awaited<ReturnType<typeof getInventory>>;
type Total = Inventory["byPartNumber"][number];

/**
 * Inventory screen with its filters: every matching load (the screen stops at 1000; the file
 * only stops at the export limit, and says so) plus the totals by PN and by location.
 */
export function inventoryExport(
  inv: Inventory,
  filters: [string, string][],
  by: string,
  now = new Date(),
): BookSpec {
  const meta: [string, string][] = [
    ["Filtros", filters.map(([k, v]) => `${k}: ${v}`).join(" · ") || "Ninguno (cargas vivas)"],
    ["Total", `${inv.totals.pieces} pzs · ${inv.totals.loads} cargas`],
    ...(inv.truncated
      ? [
          ["Aviso", `Se alcanzó el límite de ${inv.rows.length} cargas: filtra para acotar.`] as [
            string,
            string,
          ],
        ]
      : []),
    exported(by, now),
  ];
  const totals = (title: string, header: string, rows: Total[]) =>
    block<Total>({
      title,
      rows,
      empty: "Sin datos.",
      columns: [
        { header, width: 30, value: (r) => r.key },
        { header: "Cargas", numFmt: "#,##0", value: (r) => r.loads },
        { header: "Piezas", numFmt: "#,##0", value: (r) => r.pieces },
      ],
    });
  return {
    fileName: `inventario-${now.toISOString().slice(0, 10)}`,
    sheets: [
      {
        name: "Cargas",
        title: "Inventario · cargas",
        meta,
        blocks: [
          block<LoadRow>({
            rows: inv.rows,
            columns: [
              { header: "Carga", width: 18, value: (r) => displayLoadCode(r.code, r.revision) },
              { header: "Estado", width: 14, value: (r) => DISPLAY_STATUS_LABELS[r.status] },
              { header: "PN", width: 16, value: (r) => r.partNumber },
              { header: "SO", width: 14, value: (r) => r.shopOrder },
              { header: "Ubicación", width: 28, value: (r) => r.location },
              { header: "Piezas", width: 10, numFmt: "#,##0", value: (r) => r.quantity },
              { header: "Actualizada", width: 18, value: (r) => formatDateTime(r.updatedAt) },
            ],
          }),
        ],
      },
      {
        name: "Totales",
        title: "Inventario · totales",
        meta,
        blocks: [
          totals("Por número de parte", "Número de parte", inv.byPartNumber),
          totals("Por ubicación / proceso", "Ubicación / proceso", inv.byLocation),
        ],
      },
    ],
  };
}

/** Load activity of a date range (the dashboard feed, oldest first). */
export function activityExport(
  items: ActivityItem[],
  range: { from: string; to: string },
  truncated: boolean,
  by: string,
  now = new Date(),
): ExportSheet<ActivityItem> {
  return {
    fileName: `actividad-${range.from}_${range.to}`,
    sheet: "Actividad",
    title: "Actividad de cargas",
    meta: [
      ["Periodo", range.from === range.to ? range.from : `${range.from} a ${range.to}`],
      ...(truncated
        ? [
            ["Aviso", `Se alcanzó el límite de ${items.length} eventos: acorta el periodo.`] as [
              string,
              string,
            ],
          ]
        : []),
      exported(by, now),
    ],
    columns: [
      { header: "Fecha", width: 18, value: (a) => formatDateTime(a.at) },
      { header: "Carga", width: 18, value: (a) => a.loadCode },
      { header: "Evento", width: 28, value: (a) => describeEvent(a.type, a.payload).title },
      { header: "Detalle", width: 70, value: (a) => describeEvent(a.type, a.payload).detail },
      { header: "Usuario", width: 22, value: (a) => a.actor },
    ],
    rows: items,
  };
}
