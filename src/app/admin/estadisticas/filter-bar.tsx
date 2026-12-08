"use client";

import Link from "next/link";
import { useState } from "react";
import { btnPrimary, btnSecondary, inputClass, labelClass } from "@/ui/kit";
import {
  DATE_PRESETS,
  GRAINS,
  GRAIN_LABELS,
  PRESET_LABELS,
  type DatePreset,
  type StatsFilters,
} from "@/domain/stats/filters";
import type { FilterKey } from "./notes";

export type FilterOptions = {
  products: { pn: string; description: string }[];
  processes: { code: string; name: string }[];
  shifts: string[];
  locations: { code: string; name: string }[];
  users: { username: string; name: string }[];
};

const field = labelClass;
const control = `${inputClass} font-normal normal-case`;

/**
 * One row of filters above everything they scope. A plain GET form: nothing is queried until
 * "Aplicar filtros", so heavy queries never run on every keystroke.
 */
export function FilterBar({
  filters,
  options,
  applicable,
}: {
  filters: StatsFilters;
  options: FilterOptions;
  applicable: FilterKey[];
}) {
  const [preset, setPreset] = useState<DatePreset>(filters.preset);
  const [from, setFrom] = useState(filters.fromDate);
  const [to, setTo] = useState(filters.toDate);
  const shows = (k: FilterKey) => applicable.includes(k);
  const current: Record<FilterKey, string | null> = {
    pn: filters.pn,
    proc: filters.process,
    turno: filters.shift,
    loc: filters.location,
    usr: filters.user,
    g: filters.grain,
  };

  return (
    <form
      action="/admin/estadisticas"
      className="flex flex-col gap-2 rounded-control border border-line bg-panel p-2 print:hidden"
    >
      <input type="hidden" name="tab" value={filters.tab} />
      {/* Filters that do not apply here are kept so they come back on other tabs. */}
      {(Object.keys(current) as FilterKey[])
        .filter((k) => !shows(k) && current[k] && k !== "g")
        .map((k) => (
          <input key={k} type="hidden" name={k} value={current[k]!} />
        ))}
      {!shows("g") && <input type="hidden" name="g" value={filters.grain} />}

      <fieldset className="flex flex-wrap items-end gap-2">
        <legend className="sr-only">Periodo</legend>
        <div
          className="flex flex-wrap gap-0.5 rounded-control border border-line-strong bg-panel p-0.5"
          role="radiogroup"
        >
          {DATE_PRESETS.map((p) => (
            <label
              key={p}
              className={`cursor-pointer rounded-[4px] px-2.5 py-1 text-sm font-semibold transition-colors duration-150 has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-accent ${
                preset === p ? "bg-selected text-brand" : "text-ink-3 hover:bg-hover hover:text-ink"
              }`}
            >
              <input
                type="radio"
                name="r"
                value={p}
                checked={preset === p}
                onChange={() => setPreset(p)}
                className="sr-only"
              />
              {PRESET_LABELS[p]}
            </label>
          ))}
        </div>
        <label className={field}>
          Desde
          <input
            type="date"
            name="desde"
            value={from}
            onChange={(e) => {
              setFrom(e.target.value);
              setPreset("rango");
            }}
            disabled={preset !== "rango"}
            className={`${control} disabled:opacity-60`}
          />
        </label>
        <label className={field}>
          Hasta
          <input
            type="date"
            name="hasta"
            value={to}
            onChange={(e) => {
              setTo(e.target.value);
              setPreset("rango");
            }}
            disabled={preset !== "rango"}
            className={`${control} disabled:opacity-60`}
          />
        </label>
      </fieldset>

      <div className="flex flex-wrap items-end gap-2">
        {shows("pn") && (
          <label className={field}>
            Número de parte
            <input
              name="pn"
              defaultValue={filters.pn ?? ""}
              list="stats-pn"
              placeholder="Todos"
              autoComplete="off"
              className={`${control} w-44 font-mono uppercase placeholder:normal-case`}
            />
            <datalist id="stats-pn">
              {options.products.map((p) => (
                <option key={p.pn} value={p.pn}>
                  {p.description}
                </option>
              ))}
            </datalist>
          </label>
        )}
        {shows("proc") && (
          <label className={field}>
            Proceso
            <select name="proc" defaultValue={filters.process ?? ""} className={control}>
              <option value="">Todos</option>
              {options.processes.map((p) => (
                <option key={p.code} value={p.code}>
                  {p.code} {p.name}
                </option>
              ))}
            </select>
          </label>
        )}
        {shows("turno") && (
          <label className={field}>
            Turno
            <select name="turno" defaultValue={filters.shift ?? ""} className={control}>
              <option value="">Todos</option>
              {options.shifts.map((s) => (
                <option key={s}>{s}</option>
              ))}
            </select>
          </label>
        )}
        {shows("loc") && (
          <label className={field}>
            Localización
            <select name="loc" defaultValue={filters.location ?? ""} className={control}>
              <option value="">Todas</option>
              {options.locations.map((l) => (
                <option key={l.code} value={l.code}>
                  {l.code} {l.name}
                </option>
              ))}
            </select>
          </label>
        )}
        {shows("usr") && (
          <label className={field}>
            Usuario
            <select name="usr" defaultValue={filters.user ?? ""} className={control}>
              <option value="">Todos</option>
              {options.users.map((u) => (
                <option key={u.username} value={u.username}>
                  {u.name} ({u.username})
                </option>
              ))}
            </select>
          </label>
        )}
        {shows("g") && (
          <label className={field}>
            Agrupar por
            <select name="g" defaultValue={filters.grain} className={control}>
              {GRAINS.map((g) => (
                <option key={g} value={g}>
                  {GRAIN_LABELS[g]}
                </option>
              ))}
            </select>
          </label>
        )}
        <div className="ml-auto flex gap-2">
          <Link href={`/admin/estadisticas?tab=${filters.tab}`} className={btnSecondary}>
            Limpiar filtros
          </Link>
          <button className={btnPrimary}>Aplicar filtros</button>
        </div>
      </div>
    </form>
  );
}
