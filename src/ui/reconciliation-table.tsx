"use client";

import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";
import type { ReconciliationView } from "@/application/inventory";
import { resolveLineAction, validateLocationAction } from "@/app/actions/inventory";
import type { Flag, LineStatus } from "@/domain/inventory/reconcile";
import { STATUS_LABELS } from "@/domain/inventory/access";
import { formatDateTime, formatMoney, formatQty } from "./format";
import { uuidv4 } from "./uuid";

const STATUS: Record<LineStatus, { label: string; cls: string }> = {
  MATCH: { label: "Coincide", cls: "text-ok" },
  SHORTAGE: { label: "Faltante", cls: "text-hold" },
  OVERAGE: { label: "Sobrante", cls: "text-warn" },
  NOT_COUNTED: { label: "No contada", cls: "text-hold" },
  UNREGISTERED: { label: "No registrada", cls: "text-warn" },
  PENDING: { label: "Pendiente (duplicado)", cls: "text-wait" },
};
const FLAG: Record<Flag, string> = {
  DUPLICATE_SAME_LOCATION: "Posible doble conteo",
  DUPLICATE_OTHER_LOCATION: "Contada en 2+ localizaciones",
  WRONG_LOCATION: "Fuera de su localización",
  MOVED_DURING_COUNT: "Cambió durante el conteo",
  CREATED_AFTER_CUTOFF: "Creada después del corte",
  INACTIVE_IN_ATLAS: "Inactiva en ATLAS",
  UNKNOWN_CODE: "Código desconocido",
};

/** System (cut-off) vs physical vs difference. Only rendered for users allowed to see it. */
export function ReconciliationTable({ view }: { view: ReconciliationView }) {
  const router = useRouter();
  const [open, setOpen] = useState<string | null>(null);
  const [choice, setChoice] = useState<string>("");
  const [qty, setQty] = useState("");
  const [note, setNote] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [filter, setFilter] = useState<"todo" | "revisar">("revisar");
  const [pending, start] = useTransition();
  const id = useRef<string | null>(null);
  const s = view.summary;
  const lines = filter === "revisar" ? view.lines.filter((l) => l.needsReview) : view.lines;

  function resolve(key: string) {
    const request = {
      clientActionId: (id.current ??= uuidv4()),
      campaignLocationId: view.location!.id,
      lineKey: key,
      validCountId: choice && choice !== "manual" ? choice : null,
      physicalQty: choice === "manual" ? Number(qty) : null,
      note,
    };
    start(async () => {
      try {
        const res = await resolveLineAction(request);
        id.current = null;
        if (!res.ok) return setMsg({ ok: false, text: res.error.message });
        setMsg({ ok: true, text: "Conciliación registrada." });
        setOpen(null);
        router.refresh();
      } catch {
        setMsg({ ok: false, text: "Sin respuesta del servidor. Reintentar es seguro." });
      }
    });
  }

  return (
    <div className="flex flex-col gap-3" aria-live="polite">
      <section className="flex flex-wrap items-end gap-x-6 gap-y-2 rounded border-2 border-ink bg-panel p-3">
        <div>
          <div className="text-xs font-bold uppercase text-ink-2">
            {view.campaign.name} · {STATUS_LABELS[view.campaign.status]}
          </div>
          <h1 className="text-2xl font-black">
            {view.location ? `${view.location.code} · ${view.location.name}` : "Vista global"}
          </h1>
          {view.location?.validatedAt && (
            <div className="font-bold text-ok">
              ✓ Validada {formatDateTime(view.location.validatedAt)}
            </div>
          )}
        </div>
        {[
          ["Exactitud", s.accuracy === null ? "—" : `${s.accuracy}%`],
          ["Coinciden", s.match],
          ["Faltantes", s.shortage],
          ["Sobrantes", s.overage],
          ["No contadas", s.notCounted],
          ["No registradas", s.unregistered],
          ["Duplicados", s.duplicates],
          ["Por conciliar", s.toReview],
          [
            "Dif. neta",
            `${formatQty(s.netDiffPieces)} pzs · ${s.netDiffValue < 0 ? "-" : ""}$${formatMoney(Math.abs(s.netDiffValue))}`,
          ],
        ].map(([k, v]) => (
          <div key={k as string}>
            <div className="text-xs font-bold uppercase text-ink-2">{k}</div>
            <div className="text-lg font-black">{v}</div>
          </div>
        ))}
      </section>

      {msg && (
        <p
          role={msg.ok ? "status" : "alert"}
          className={`rounded border-2 p-2 font-bold ${msg.ok ? "border-ok bg-ok-bg text-ok" : "border-hold bg-hold-bg text-hold"}`}
        >
          {msg.text}
        </p>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <button
          onClick={() => setFilter("revisar")}
          className={`rounded border-2 px-3 py-1 text-sm font-bold ${filter === "revisar" ? "border-brand bg-brand text-brand-ink" : "border-ink"}`}
        >
          Con diferencia o alerta ({view.lines.filter((l) => l.needsReview).length})
        </button>
        <button
          onClick={() => setFilter("todo")}
          className={`rounded border-2 px-3 py-1 text-sm font-bold ${filter === "todo" ? "border-brand bg-brand text-brand-ink" : "border-ink"}`}
        >
          Todas ({view.lines.length})
        </button>
        {view.access.canValidate && view.location && !view.location.validatedAt && (
          <button
            disabled={pending || s.toReview > 0}
            title={s.toReview > 0 ? "Faltan líneas por conciliar" : ""}
            onClick={() =>
              start(async () => {
                const res = await validateLocationAction({ campaignLocationId: view.location!.id });
                setMsg(
                  res.ok
                    ? { ok: true, text: "Localización validada." }
                    : { ok: false, text: res.error.message },
                );
                router.refresh();
              })
            }
            className="ml-auto h-12 rounded bg-ok px-4 font-black text-white disabled:opacity-40"
          >
            VALIDAR LOCALIZACIÓN
          </button>
        )}
      </div>

      <div className="overflow-x-auto rounded border border-line bg-panel">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b-2 border-ink text-left text-xs uppercase text-ink-2">
              <th className="px-2 py-1">Carga</th>
              <th className="px-2 py-1">PN</th>
              <th className="px-2 py-1 text-right">Sistema (corte)</th>
              <th className="px-2 py-1">Capturas</th>
              <th className="px-2 py-1 text-right">Físico</th>
              <th className="px-2 py-1 text-right">Diferencia</th>
              <th className="px-2 py-1">Estado</th>
              <th className="px-2 py-1">Conciliación</th>
            </tr>
          </thead>
          <tbody>
            {lines.length === 0 && (
              <tr>
                <td colSpan={8} className="p-3 text-ink-3">
                  Sin líneas.
                </td>
              </tr>
            )}
            {lines.map((l) => (
              <tr key={l.key} className="border-b border-line align-top">
                <td className="px-2 py-1 font-mono font-bold">{l.code}</td>
                <td className="px-2 py-1">{l.partNumber ?? "—"}</td>
                <td className="px-2 py-1 text-right">
                  {l.systemQty === null ? "—" : formatQty(l.systemQty)}
                </td>
                <td className="px-2 py-1">
                  {l.counts.length === 0 && <span className="text-ink-3">—</span>}
                  {l.counts.map((c) => (
                    <div key={c.id} className="whitespace-nowrap">
                      {c.location}: <b>{formatQty(c.countedQty)}</b>{" "}
                      <span className="text-xs text-ink-2">({c.countedBy})</span>
                    </div>
                  ))}
                  {l.expectedLocationIds.length > 0 && (
                    <div className="text-xs text-ink-3">
                      Esperada en {l.expectedLocationIds.join(", ")}
                    </div>
                  )}
                </td>
                <td className="px-2 py-1 text-right font-bold">
                  {l.countedQty === null ? "?" : formatQty(l.countedQty)}
                </td>
                <td
                  className={`px-2 py-1 text-right font-bold ${l.diff && l.diff < 0 ? "text-hold" : l.diff ? "text-warn" : ""}`}
                >
                  {l.diff === null ? "?" : `${l.diff > 0 ? "+" : ""}${formatQty(l.diff)}`}
                </td>
                <td className="px-2 py-1">
                  <div className={`font-bold ${STATUS[l.status].cls}`}>
                    {STATUS[l.status].label}
                  </div>
                  {l.flags.map((f) => (
                    <div key={f} className="text-xs font-semibold text-warn">
                      ▲ {FLAG[f]}
                    </div>
                  ))}
                </td>
                <td className="px-2 py-1">
                  {l.resolution && (
                    <div className={l.reviewed ? "" : "text-ink-3 line-through"}>
                      {formatQty(l.resolution.physicalQty)} pzs · {l.resolution.note}
                      <div className="text-xs text-ink-2">
                        {l.resolution.by} · {formatDateTime(l.resolution.at)}
                      </div>
                    </div>
                  )}
                  {view.access.canResolve &&
                    l.needsReview &&
                    !view.location?.validatedAt &&
                    (open === l.key ? (
                      <div className="mt-1 flex min-w-64 flex-col gap-1 rounded border border-ink p-2">
                        {l.counts.map((c) => (
                          <label key={c.id} className="flex items-center gap-1">
                            <input
                              type="radio"
                              name={`c-${l.key}`}
                              checked={choice === c.id}
                              onChange={() => {
                                setChoice(c.id);
                                id.current = null;
                              }}
                            />
                            Válida: {c.location} {formatQty(c.countedQty)}
                          </label>
                        ))}
                        <label className="flex items-center gap-1">
                          <input
                            type="radio"
                            name={`c-${l.key}`}
                            checked={choice === "manual"}
                            onChange={() => {
                              setChoice("manual");
                              id.current = null;
                            }}
                          />
                          Cantidad física verificada:
                          <input
                            inputMode="numeric"
                            value={qty}
                            onChange={(e) => {
                              setQty(e.target.value.replace(/\D/g, ""));
                              setChoice("manual");
                              id.current = null;
                            }}
                            className="h-8 w-24 rounded border border-ink px-1"
                          />
                        </label>
                        <input
                          placeholder="Nota (obligatoria)"
                          value={note}
                          onChange={(e) => {
                            setNote(e.target.value);
                            id.current = null;
                          }}
                          className="h-9 rounded border border-ink px-2"
                        />
                        <div className="flex gap-1">
                          <button
                            onClick={() => setOpen(null)}
                            className="h-9 flex-1 rounded border border-ink font-bold"
                          >
                            Cancelar
                          </button>
                          <button
                            disabled={
                              pending ||
                              !note.trim() ||
                              !choice ||
                              (choice === "manual" && qty === "")
                            }
                            onClick={() => resolve(l.key)}
                            className="h-9 flex-1 rounded bg-brand font-bold text-brand-ink disabled:opacity-40"
                          >
                            Guardar conciliación
                          </button>
                        </div>
                      </div>
                    ) : (
                      !l.reviewed && (
                        <button
                          onClick={() => {
                            setOpen(l.key);
                            setChoice(l.counts.length === 1 ? l.counts[0].id : "");
                            setQty("");
                            setNote("");
                            id.current = null;
                          }}
                          className="mt-1 rounded border border-brand px-2 py-1 text-xs font-bold text-brand"
                        >
                          Conciliar
                        </button>
                      )
                    ))}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="text-xs text-ink-3">
        La conciliación no modifica cantidades en ATLAS. Cualquier corrección se hace después con
        las acciones operativas auditadas (BR-15).
      </p>
    </div>
  );
}
