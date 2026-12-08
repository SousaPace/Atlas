import { Download } from "lucide-react";
import { filtersToQuery, type StatsFilters } from "@/domain/stats/filters";
import { btnPrimary, btnSecondary } from "@/ui/kit";
import { EXPORT_SECTIONS, SECTION_LABELS } from "./export";

/**
 * "Descargar Excel" with a section selector. A plain GET form to the export route carrying the
 * APPLIED filters (from the URL), so the file matches what the page shows.
 */
export function ExportPicker({ filters }: { filters: StatsFilters }) {
  const applied = [...new URLSearchParams(filtersToQuery(filters)).entries()].filter(
    ([k]) => k !== "tab",
  );
  return (
    <details className="relative">
      <summary
        className={`${btnSecondary} cursor-pointer list-none [&::-webkit-details-marker]:hidden`}
      >
        <Download size={16} aria-hidden />
        Descargar Excel
      </summary>
      <form
        action="/api/export/estadisticas"
        className="absolute right-0 z-10 mt-1 flex w-72 flex-col gap-1 rounded-control border border-line-strong bg-panel p-2 text-sm shadow-float"
      >
        {applied.map(([k, v]) => (
          <input key={k} type="hidden" name={k} value={v} />
        ))}
        <span className="text-xs font-medium text-ink-3">Secciones a incluir</span>
        {EXPORT_SECTIONS.map((s) => (
          <label key={s} className="flex items-center gap-2">
            <input
              type="checkbox"
              name="s"
              value={s}
              defaultChecked={s === "resumen" || s === filters.tab}
            />
            {SECTION_LABELS[s]}
          </label>
        ))}
        <span className="text-xs text-ink-2">
          Con los filtros aplicados. Incluye las notas (DATA GAP y reglas pendientes).
        </span>
        <button className={`${btnPrimary} mt-1`}>Descargar</button>
      </form>
    </details>
  );
}
