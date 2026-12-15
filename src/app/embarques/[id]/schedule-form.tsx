"use client";

import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";
import { scheduleShipmentAction } from "@/app/actions/operations";
import { SHIPPING_DOCKS } from "@/domain/shipping";
import { uuidv4 } from "@/ui/uuid";

export type ScheduleValue = { dock: number; date: string; start: string; end: string } | null;

const input = "h-12 rounded-control border border-line-strong px-2 text-base";

/**
 * BR-50: dock (andén) + attention window of a draft shipment. What the warehouse board and the
 * dock TV show. Shipped or cancelled shipments only display it.
 */
export function ScheduleForm({
  shipmentId,
  customer: initialCustomer,
  value,
  editable,
  today,
}: {
  shipmentId: string;
  customer: string | null;
  value: ScheduleValue;
  editable: boolean;
  /** Plant date, default for a new schedule. */
  today: string;
}) {
  const router = useRouter();
  const [customer, setCustomer] = useState(initialCustomer ?? "");
  const [dock, setDock] = useState(value ? String(value.dock) : "");
  const [date, setDate] = useState(value?.date ?? today);
  const [start, setStart] = useState(value?.start ?? "");
  const [end, setEnd] = useState(value?.end ?? "");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, startTx] = useTransition();
  const id = useRef<string | null>(null);

  if (!editable) {
    return (
      <p className="text-sm text-ink-2">
        Cliente: {initialCustomer ?? "—"} ·{" "}
        {value
          ? `Andén ${value.dock} · ${value.date} · ventana ${value.start}–${value.end}`
          : "Sin andén ni ventana."}
      </p>
    );
  }

  function save(schedule: ScheduleValue) {
    const clientActionId = (id.current ??= uuidv4());
    startTx(async () => {
      try {
        const res = await scheduleShipmentAction({
          clientActionId,
          shipmentId,
          customer,
          schedule,
        });
        id.current = null;
        if (!res.ok) return setMsg({ ok: false, text: res.error.message });
        setMsg({
          ok: true,
          text: schedule ? "Andén y ventana guardados." : "Quitado de la agenda.",
        });
        router.refresh();
      } catch {
        setMsg({ ok: false, text: "Sin respuesta del servidor. Reintentar es seguro." });
      }
    });
  }

  return (
    <form
      className="flex flex-wrap items-end gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        save({ dock: Number(dock), date, start, end });
      }}
      onChange={() => (id.current = null)}
    >
      <label className="flex flex-col text-xs font-medium text-ink-3">
        Cliente
        <input
          value={customer}
          onChange={(e) => setCustomer(e.target.value)}
          maxLength={120}
          placeholder="Nombre del cliente"
          className={`${input} w-64`}
        />
      </label>
      <label className="flex flex-col text-xs font-medium text-ink-3">
        Andén
        <select required value={dock} onChange={(e) => setDock(e.target.value)} className={input}>
          <option value="">—</option>
          {Array.from({ length: SHIPPING_DOCKS }, (_, i) => (
            <option key={i + 1} value={i + 1}>
              {i + 1}
            </option>
          ))}
        </select>
      </label>
      <label className="flex flex-col text-xs font-medium text-ink-3">
        Fecha
        <input
          type="date"
          required
          value={date}
          onChange={(e) => setDate(e.target.value)}
          className={input}
        />
      </label>
      <label className="flex flex-col text-xs font-medium text-ink-3">
        Ventana de atención: desde
        <input
          type="time"
          required
          value={start}
          onChange={(e) => setStart(e.target.value)}
          className={input}
        />
      </label>
      <label className="flex flex-col text-xs font-medium text-ink-3">
        hasta
        <input
          type="time"
          required
          value={end}
          onChange={(e) => setEnd(e.target.value)}
          className={input}
        />
      </label>
      <button
        disabled={pending}
        className="h-12 rounded bg-brand px-4 font-semibold text-brand-ink disabled:opacity-60"
      >
        {pending ? "Guardando…" : "Guardar"}
      </button>
      {value && (
        <button
          type="button"
          disabled={pending}
          onClick={() => save(null)}
          className="h-12 rounded border border-line-strong px-4 font-semibold text-ink-2"
        >
          Quitar de la agenda
        </button>
      )}
      {msg && (
        <p
          role={msg.ok ? "status" : "alert"}
          className={`w-full font-semibold ${msg.ok ? "text-ok" : "text-hold"}`}
        >
          {msg.text}
        </p>
      )}
    </form>
  );
}
