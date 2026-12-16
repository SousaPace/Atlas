"use client";

import { Search } from "lucide-react";
import { useMemo, useState } from "react";
import { cx, inputClass, table } from "./kit";

/** Event families for the history filter (presentation only; the history itself never changes). */
export type HistoryCategory =
  | "created"
  | "seal"
  | "location"
  | "quantity"
  | "hold"
  | "rework"
  | "scrap"
  | "warehouse"
  | "other";

export const HISTORY_CATEGORY_LABELS: Record<HistoryCategory, string> = {
  created: "Creación y tickets",
  seal: "Sellos y movimientos",
  location: "Ubicación",
  quantity: "Cantidad y número de parte",
  hold: "HOLD",
  rework: "Retrabajo y enlaces",
  scrap: "Scrap",
  warehouse: "Almacén, embarque y devoluciones",
  other: "Otros",
};

const CATEGORY_OF: Record<string, HistoryCategory> = {
  LOAD_CREATED: "created",
  TICKET_PRINTED: "created",
  SHOP_ORDER_PN_DIFFERS: "created",
  LOAD_CONVERSION_CREATED: "created",
  CYCLE_SEALED: "seal",
  QUALITY_SEALED: "seal",
  PROCESS_COMPLETED: "seal",
  PROCESS_MOVED: "seal",
  VALIDATION_CANCELLED: "seal",
  RCV_APPROVED: "seal",
  RCV_REJECTED: "seal",
  LOCATION_CONFIRMED: "location",
  LOAD_MISPLACED_REPORTED: "location",
  MISPLACEMENT_DISMISSED: "location",
  STEP_FILLED_BY_ADMIN: "location",
  LOAD_RELOCATED: "location",
  QUANTITY_ADJUSTED: "quantity",
  QUANTITY_INCREASE_REQUESTED: "quantity",
  QUANTITY_INCREASE_REJECTED: "quantity",
  LOAD_DEPLETED: "quantity",
  PN_CORRECTED: "quantity",
  LOAD_CONVERTED: "quantity",
  HOLD_CREATED: "hold",
  HOLD_RELEASED: "hold",
  REWORK_STARTED: "rework",
  REWORK_COMPLETED: "rework",
  REWORK_SPLIT: "rework",
  LOAD_SPLIT_CREATED: "rework",
  LOAD_LINKED: "rework",
  SCRAP_RECORDED: "scrap",
  PRE_WAREHOUSE_ENTERED: "warehouse",
  WAREHOUSE_ENTERED: "warehouse",
  SHIP_STEP_COMPLETED: "warehouse",
  SHIP_STEP_REOPENED: "warehouse",
  SHIPMENT_COMPLETED: "warehouse",
  RETURN_RECEIVED: "warehouse",
  RETURN_LOAD_CREATED: "warehouse",
  RETURN_DISPOSITIONED: "warehouse",
  LOAD_TRASHED: "other",
  LOAD_RESTORED: "other",
};

export function historyCategory(type: string): HistoryCategory {
  return CATEGORY_OF[type] ?? "other";
}

/** Discreet marker per family: a 3 px edge on the date cell. */
const EDGE: Record<HistoryCategory, string> = {
  created: "border-l-accent",
  seal: "border-l-ok",
  location: "border-l-edge-info",
  quantity: "border-l-edge-warning",
  hold: "border-l-edge-critical",
  rework: "border-l-edge-warning",
  scrap: "border-l-edge-critical",
  warehouse: "border-l-silver",
  other: "border-l-line-strong",
};

export type HistoryRow = {
  id: string;
  /** Already formatted in plant time. */
  at: string;
  type: string;
  title: string;
  detail: string;
  actor: string;
  role: string;
  version: number;
};

/** Immutable history as a filterable table. Rows arrive newest first and keep that order. */
export function LoadHistory({ rows }: { rows: HistoryRow[] }) {
  const [category, setCategory] = useState<HistoryCategory | "">("");
  const [query, setQuery] = useState("");

  const counts = useMemo(() => {
    const c = new Map<HistoryCategory, number>();
    for (const r of rows) {
      const k = historyCategory(r.type);
      c.set(k, (c.get(k) ?? 0) + 1);
    }
    return c;
  }, [rows]);

  const q = query.trim().toLocaleLowerCase("es");
  const shown = rows.filter(
    (r) =>
      (!category || historyCategory(r.type) === category) &&
      (!q ||
        `${r.at} ${r.title} ${r.detail} ${r.actor} ${r.role}`.toLocaleLowerCase("es").includes(q)),
  );

  return (
    <div className="flex flex-col">
      <div className="flex flex-wrap items-center gap-2 border-b border-line px-3 py-2">
        <label className="sr-only" htmlFor="history-type">
          Tipo de evento
        </label>
        <select
          id="history-type"
          value={category}
          onChange={(e) => setCategory(e.target.value as HistoryCategory | "")}
          className={cx(inputClass, "h-8")}
        >
          <option value="">Todos los eventos ({rows.length})</option>
          {(Object.keys(HISTORY_CATEGORY_LABELS) as HistoryCategory[])
            .filter((k) => counts.has(k))
            .map((k) => (
              <option key={k} value={k}>
                {HISTORY_CATEGORY_LABELS[k]} ({counts.get(k)})
              </option>
            ))}
        </select>
        <div className="relative min-w-[10rem] flex-1 sm:max-w-xs">
          <Search
            size={14}
            aria-hidden
            className="pointer-events-none absolute top-1/2 left-2 -translate-y-1/2 text-ink-3"
          />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Buscar en el historial"
            aria-label="Buscar en el historial"
            className={cx(inputClass, "h-8 w-full pl-7")}
          />
        </div>
        <span className="tabular ml-auto text-xs text-ink-3" aria-live="polite">
          {shown.length === rows.length
            ? `${rows.length} eventos`
            : `${shown.length} de ${rows.length} eventos`}
        </span>
      </div>
      <div className="max-h-[30rem] overflow-auto">
        <table className={table.table}>
          <thead className={table.thead}>
            <tr>
              <th className={table.th}>Fecha</th>
              <th className={table.th}>Evento</th>
              <th className={table.th}>Detalle</th>
              <th className={table.th}>Usuario</th>
              <th className={table.th}>Rol</th>
              <th className={table.thNum}>Versión</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((r) => (
              <tr key={r.id} className={table.tr}>
                <td
                  className={cx(
                    table.td,
                    "border-l-[3px] py-1 whitespace-nowrap text-ink-2",
                    EDGE[historyCategory(r.type)],
                  )}
                >
                  {r.at}
                </td>
                <td className={cx(table.td, "py-1 font-semibold whitespace-nowrap")}>{r.title}</td>
                <td className={cx(table.td, "py-1 text-ink-2")}>{r.detail}</td>
                <td className={cx(table.td, "py-1 whitespace-nowrap")}>{r.actor}</td>
                <td className={cx(table.td, "py-1 whitespace-nowrap text-ink-3")}>{r.role}</td>
                <td className={cx(table.tdNum, "py-1 text-ink-3")}>{r.version}</td>
              </tr>
            ))}
            {shown.length === 0 && (
              <tr>
                <td colSpan={6} className="px-3 py-4 text-center text-xs text-ink-3">
                  Ningún evento coincide con el filtro.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
