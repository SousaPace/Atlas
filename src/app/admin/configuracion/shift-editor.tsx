"use client";

import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";
import type { ShiftDef } from "@/domain/shifts";
import { uuidv4 } from "@/ui/uuid";
import { configCommandAction } from "./actions";
import { useReadOnly } from "@/ui/read-only";
import { inputClass } from "@/ui/kit";

const DAYS = ["Lunes", "Martes", "Miércoles", "Jueves", "Viernes", "Sábado", "Domingo"];
const control = inputClass;

/**
 * Edits a NEW schedule version (BR-41): starts from the current one, applies from a future
 * date. The server validates overlaps and dates again.
 */
export function ShiftEditor({
  current,
  timeZone,
  minDate,
}: {
  current: ShiftDef[];
  timeZone: string;
  minDate: string;
}) {
  const readOnly = useReadOnly();
  const router = useRouter();
  const [rows, setRows] = useState<ShiftDef[]>(current);
  const [effectiveFrom, setEffectiveFrom] = useState(minDate);
  const [tz, setTz] = useState(timeZone);
  const [note, setNote] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, start] = useTransition();
  const actionId = useRef<string | null>(null);
  const set = (i: number, patch: Partial<ShiftDef>) =>
    setRows(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));

  function submit() {
    if (!window.confirm(`El nuevo horario aplicará desde ${effectiveFrom}. ¿Continuar?`)) return;
    const req = {
      clientActionId: (actionId.current ??= uuidv4()),
      effectiveFrom,
      timeZone: tz,
      shifts: rows,
      note: note || null,
    };
    start(async () => {
      try {
        const res = await configCommandAction("scheduleShiftVersion", req);
        actionId.current = null;
        if (!res.ok) return setMsg({ ok: false, text: res.error.message });
        setMsg({ ok: true, text: "Horario programado." });
        router.refresh();
      } catch {
        setMsg({ ok: false, text: "Sin respuesta del servidor. Reintentar es seguro." });
      }
    });
  }

  if (readOnly) return null; // ADMIN_READONLY: no actions
  return (
    <div className="flex flex-col gap-2 p-2">
      <table className="w-full max-w-2xl border-collapse text-sm">
        <thead>
          <tr className="bg-surface-2 text-left text-xs font-semibold text-ink-3">
            <th className="px-1 py-1">Día que inicia</th>
            <th className="px-1 py-1">Turno</th>
            <th className="px-1 py-1">Inicio</th>
            <th className="px-1 py-1">Fin</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i} className="border-b border-line">
              <td className="px-1 py-0.5">
                <select
                  value={r.weekday}
                  onChange={(e) => set(i, { weekday: Number(e.target.value) })}
                  className={control}
                  aria-label="Día"
                >
                  {DAYS.map((d, k) => (
                    <option key={d} value={k + 1}>
                      {d}
                    </option>
                  ))}
                </select>
              </td>
              <td className="px-1 py-0.5">
                <input
                  value={r.name}
                  onChange={(e) => set(i, { name: e.target.value })}
                  className={`${control} w-32`}
                  aria-label="Nombre del turno"
                />
              </td>
              <td className="px-1 py-0.5">
                <input
                  type="time"
                  value={r.start}
                  onChange={(e) => set(i, { start: e.target.value })}
                  className={control}
                  aria-label="Inicio"
                />
              </td>
              <td className="px-1 py-0.5">
                <input
                  type="time"
                  value={r.end}
                  onChange={(e) => set(i, { end: e.target.value })}
                  className={control}
                  aria-label="Fin"
                />
              </td>
              <td className="px-1 py-0.5">
                <button
                  type="button"
                  onClick={() => setRows(rows.filter((_, j) => j !== i))}
                  className="h-9 rounded-control border border-line-strong px-2 text-xs font-semibold"
                >
                  Quitar
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="text-xs text-ink-2">
        Si el fin es menor o igual al inicio, el turno termina al día siguiente. Los días sin turnos
        no tienen sesión ni meta diaria.
      </p>
      <div className="flex flex-wrap items-end gap-2">
        <button
          type="button"
          onClick={() => setRows([...rows, { weekday: 1, name: "", start: "07:00", end: "15:00" }])}
          className="h-9 rounded-control border border-line-strong px-3 text-sm font-semibold"
        >
          + Agregar turno
        </button>
        <label className="flex flex-col text-xs font-medium text-ink-3">
          Aplica desde *
          <input
            type="date"
            min={minDate}
            value={effectiveFrom}
            onChange={(e) => setEffectiveFrom(e.target.value)}
            className={control}
          />
        </label>
        <label className="flex flex-col text-xs font-medium text-ink-3">
          Zona horaria
          <input value={tz} onChange={(e) => setTz(e.target.value)} className={`${control} w-56`} />
        </label>
        <label className="flex flex-col text-xs font-medium text-ink-3">
          Nota
          <input
            value={note}
            onChange={(e) => setNote(e.target.value)}
            className={`${control} w-64`}
          />
        </label>
        <button
          type="button"
          onClick={submit}
          disabled={pending}
          className="h-9 rounded bg-brand px-3 text-sm font-semibold text-white disabled:opacity-60"
        >
          {pending ? "Guardando…" : "Programar horario"}
        </button>
        {msg && (
          <span
            role="status"
            className={`text-sm font-semibold ${msg.ok ? "text-ok" : "text-hold"}`}
          >
            {msg.text}
          </span>
        )}
      </div>
    </div>
  );
}
