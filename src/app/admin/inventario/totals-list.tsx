"use client";

import { Search } from "lucide-react";
import { useMemo, useState } from "react";
import { formatQty } from "@/ui/format";
import { inputClass, cx, table as t } from "@/ui/kit";

export type TotalRow = { key: string; loads: number; pieces: number };

/** Rows visible before the list scrolls (owner's decision, 2026-12-30). */
export const VISIBLE_ROWS = 6;
/** Height of one row: 1.5 py (12px) + 20px line of 13px text + 1px border. */
const ROW_PX = 33;

/**
 * Totals by part number or by location: a text filter and a list that shows at most
 * VISIBLE_ROWS rows, the rest reachable by scrolling inside the panel. The filter is local
 * (the server already applied the screen's filters), so typing never reloads the page.
 */
export function TotalsList({ rows, label }: { rows: TotalRow[]; label: string }) {
  const [q, setQ] = useState("");
  const shown = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return needle ? rows.filter((r) => r.key.toLowerCase().includes(needle)) : rows;
  }, [rows, q]);
  if (rows.length === 0) return <p className="px-3 py-2 text-sm text-ink-3">Sin datos.</p>;
  return (
    <div>
      <div className="flex items-center gap-2 border-b border-line px-3 py-2">
        <label className="relative flex-1">
          <Search
            size={14}
            aria-hidden
            className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-ink-3"
          />
          <input
            type="search"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder={`Filtrar ${label}…`}
            aria-label={`Filtrar ${label}`}
            className={cx(inputClass, "h-8 w-full pl-8 text-[13px]")}
          />
        </label>
        <span className="tabular text-xs whitespace-nowrap text-ink-3">
          {shown.length === rows.length ? rows.length : `${shown.length} de ${rows.length}`}
        </span>
      </div>
      {shown.length === 0 ? (
        <p className="px-3 py-2 text-sm text-ink-3">Nada coincide con “{q.trim()}”.</p>
      ) : (
        <div className="overflow-y-auto" style={{ maxHeight: VISIBLE_ROWS * ROW_PX }}>
          <table className={t.table}>
            <tbody>
              {shown.map((r) => (
                <tr key={r.key} className={t.tr}>
                  <td className={t.td}>{r.key}</td>
                  <td className={`${t.tdNum} text-ink-3`}>{r.loads} cargas</td>
                  <td className={`${t.tdNum} font-semibold`}>{formatQty(r.pieces)} pzs</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
