"use client";

import { useMemo, useState } from "react";
import type { LoadRow } from "@/application/queries/admin";
import type { DisplayStatus } from "@/domain/load/status";
import { btnSecondary, cx, inputClass, labelClass } from "@/ui/kit";
import { LoadTable } from "@/ui/load-table";
import { paginate } from "@/ui/pager";
import { STATUS_LABELS } from "@/ui/status-badge";

/** Loads per page (owner's decision, 2026-12-30). */
export const LOADS_PAGE_SIZE = 10;

type Filters = { code: string; status: string; pn: string; so: string; location: string };
const EMPTY: Filters = { code: "", status: "", pn: "", so: "", location: "" };

const has = (hay: string, needle: string) =>
  !needle || hay.toLowerCase().includes(needle.trim().toLowerCase());

/**
 * The inventory's load list: local filters (load code, status, part number, shop order,
 * location) over the rows the server already selected, 10 per page. Typing never reloads the
 * page; the page goes back to 1 whenever a filter changes.
 */
export function LoadsBrowser({ rows }: { rows: LoadRow[] }) {
  const [f, setF] = useState<Filters>(EMPTY);
  const [page, setPage] = useState(1);
  const set = (k: keyof Filters) => (v: string) => {
    setF((prev) => ({ ...prev, [k]: v }));
    setPage(1);
  };
  const statuses = useMemo(
    () =>
      (Object.keys(STATUS_LABELS) as DisplayStatus[]).filter((s) =>
        rows.some((r) => r.status === s),
      ),
    [rows],
  );
  const shown = useMemo(
    () =>
      rows.filter(
        (r) =>
          has(r.code, f.code) &&
          (!f.status || r.status === f.status) &&
          has(r.partNumber, f.pn) &&
          has(r.shopOrder, f.so) &&
          has(r.location, f.location),
      ),
    [rows, f],
  );
  const slice = paginate(shown, String(page), LOADS_PAGE_SIZE);
  const active = Object.values(f).some((v) => v.trim());
  const small = cx(btnSecondary, "h-7 px-2 text-xs");
  const field = cx(inputClass, "h-8 w-full text-[13px]");

  if (rows.length === 0) return <LoadTable rows={rows} />;
  return (
    <div>
      <div className="grid gap-x-3 gap-y-2 border-b border-line px-3 py-2 sm:grid-cols-2 lg:grid-cols-[1fr_1fr_1fr_1fr_1.4fr_auto] lg:items-end">
        <label className={labelClass}>
          Carga
          <input
            type="search"
            value={f.code}
            onChange={(e) => set("code")(e.target.value)}
            placeholder="LOAD-000123"
            className={cx(field, "font-mono")}
          />
        </label>
        <label className={labelClass}>
          Estado
          <select
            value={f.status}
            onChange={(e) => set("status")(e.target.value)}
            className={field}
          >
            <option value="">Todos</option>
            {statuses.map((s) => (
              <option key={s} value={s}>
                {STATUS_LABELS[s]}
              </option>
            ))}
          </select>
        </label>
        <label className={labelClass}>
          PN
          <input
            type="search"
            value={f.pn}
            onChange={(e) => set("pn")(e.target.value)}
            placeholder="Número de parte"
            className={cx(field, "font-mono")}
          />
        </label>
        <label className={labelClass}>
          SO
          <input
            type="search"
            value={f.so}
            onChange={(e) => set("so")(e.target.value)}
            placeholder="Shop order"
            className={cx(field, "font-mono")}
          />
        </label>
        <label className={labelClass}>
          Ubicación
          <input
            type="search"
            value={f.location}
            onChange={(e) => set("location")(e.target.value)}
            placeholder="Proceso o almacén"
            className={field}
          />
        </label>
        <button
          type="button"
          onClick={() => {
            setF(EMPTY);
            setPage(1);
          }}
          disabled={!active}
          className={cx(small, "h-8", !active && "pointer-events-none opacity-40")}
        >
          Limpiar
        </button>
      </div>
      <LoadTable rows={slice.rows} empty="Ninguna carga coincide con los filtros." />
      <nav
        aria-label="Paginación de cargas"
        className="flex items-center gap-2 border-t border-line px-3 py-2 text-xs text-ink-3"
      >
        <span className="tabular">
          Página {slice.page} de {slice.pages} ·{" "}
          {active ? `${shown.length} de ${rows.length} cargas` : `${rows.length} cargas`}
        </span>
        <div className="ml-auto flex gap-1">
          <button
            type="button"
            onClick={() => setPage((p) => Math.max(1, p - 1))}
            disabled={slice.page <= 1}
            className={cx(small, slice.page <= 1 && "pointer-events-none opacity-40")}
          >
            ‹ Anterior
          </button>
          <button
            type="button"
            onClick={() => setPage((p) => Math.min(slice.pages, p + 1))}
            disabled={slice.page >= slice.pages}
            className={cx(small, slice.page >= slice.pages && "pointer-events-none opacity-40")}
          >
            Siguiente ›
          </button>
        </div>
      </nav>
    </div>
  );
}
