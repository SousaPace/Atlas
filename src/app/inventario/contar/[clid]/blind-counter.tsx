"use client";

import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";
import {
  captureCountAction,
  identifyForCountAction,
  voidCountAction,
} from "@/app/actions/inventory";
import { formatQty, formatTime } from "@/ui/format";
import { ScanInput } from "@/ui/scan-input";
import { uuidv4 } from "@/ui/uuid";
import { fixScannedText } from "@/domain/ids";

type Capture = {
  id: string;
  scannedCode: string;
  countedQty: number;
  countedAt: string;
  voidedAt: string | null;
  voidReason: string | null;
};
type Identity =
  | { known: true; code: string; partNumber: string; description: string }
  | { known: false; code: string };

/** Scan → identify (no quantity shown) → type the physical count → save. */
export function BlindCounter({
  campaignLocationId,
  captures,
}: {
  campaignLocationId: string;
  captures: Capture[];
}) {
  const router = useRouter();
  const [item, setItem] = useState<Identity | null>(null);
  const [qty, setQty] = useState("");
  const [pn, setPn] = useState("");
  const [notes, setNotes] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [voiding, setVoiding] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const [pending, start] = useTransition();
  const id = useRef<string | null>(null);

  function reset() {
    setItem(null);
    setQty("");
    setPn("");
    setNotes("");
    id.current = null;
  }

  function save() {
    if (!item || qty === "") return;
    const request = {
      clientActionId: (id.current ??= uuidv4()),
      campaignLocationId,
      code: item.code,
      countedQty: Number(qty),
      partNumberNote: pn || null,
      notes: notes || null,
    };
    start(async () => {
      try {
        const res = await captureCountAction(request);
        if (!res.ok) {
          id.current = null;
          return setMsg({ ok: false, text: res.error.message });
        }
        setMsg({
          ok: true,
          text: `Guardado: ${request.code} — ${formatQty(request.countedQty)} pzs`,
        });
        reset();
        router.refresh();
      } catch {
        setMsg({
          ok: false,
          text: "Sin respuesta del servidor. Presiona GUARDAR otra vez: no se duplicará.",
        });
      }
    });
  }

  const active = captures.filter((c) => !c.voidedAt);
  return (
    <div className="flex flex-col gap-3" aria-live="polite">
      {msg && (
        <p
          role={msg.ok ? "status" : "alert"}
          className={`rounded-control border p-3 text-lg font-semibold ${msg.ok ? "border-ok/30 bg-ok-bg text-ok" : "border-hold/30 bg-hold-bg text-hold"}`}
        >
          {msg.ok && "✓ "}
          {msg.text}
        </p>
      )}

      {!item ? (
        <>
          <ScanInput
            label="Escanea el ticket de la carga"
            disabled={pending}
            onScan={(code) =>
              start(async () => {
                const res = await identifyForCountAction(campaignLocationId, code);
                if (!res.ok) return setMsg({ ok: false, text: res.error.message });
                setMsg(null);
                setItem(res.data as Identity);
              })
            }
          />
          <button
            type="button"
            onClick={() => setItem({ known: false, code: "SIN TICKET" })}
            className="h-12 rounded-control border border-line-strong font-semibold"
          >
            Material sin ticket / ilegible
          </button>
        </>
      ) : (
        <section className="flex flex-col gap-3 rounded-card border border-line bg-panel p-3 shadow-card">
          <div>
            <div className="font-mono text-2xl font-semibold">{item.code}</div>
            {item.known ? (
              <div className="font-semibold">
                {item.partNumber} · {item.description}
              </div>
            ) : (
              <div className="font-semibold text-warn">
                No registrado en ATLAS: identifica el material.
              </div>
            )}
          </div>
          {!item.known && (
            <>
              <label className="flex flex-col gap-1 font-semibold">
                Número de parte (si se conoce)
                <input
                  value={pn}
                  maxLength={60}
                  onChange={(e) => {
                    setPn(fixScannedText(e.target.value));
                    id.current = null;
                  }}
                  className="h-12 rounded-control border border-line-strong px-2"
                />
              </label>
              <label className="flex flex-col gap-1 font-semibold">
                Nota
                <input
                  value={notes}
                  maxLength={500}
                  onChange={(e) => {
                    setNotes(e.target.value);
                    id.current = null;
                  }}
                  className="h-12 rounded-control border border-line-strong px-2"
                />
              </label>
            </>
          )}
          <label className="flex flex-col gap-1 font-semibold">
            Piezas contadas físicamente
            <input
              autoFocus
              inputMode="numeric"
              value={qty}
              onChange={(e) => {
                setQty(e.target.value.replace(/\D/g, ""));
                id.current = null;
              }}
              className="h-20 rounded-control border border-line-strong px-3 text-4xl font-semibold"
            />
          </label>
          <div className="grid grid-cols-2 gap-2">
            <button
              onClick={reset}
              disabled={pending}
              className="h-16 rounded-control border border-line-strong text-lg font-semibold"
            >
              CANCELAR
            </button>
            <button
              onClick={save}
              disabled={pending || qty === ""}
              className="h-16 rounded bg-ok text-lg font-semibold text-white disabled:opacity-40"
            >
              {pending ? "GUARDANDO…" : "GUARDAR"}
            </button>
          </div>
        </section>
      )}

      <section className="rounded-control border border-line bg-panel">
        <h2 className="border-b border-line px-2 py-1.5 text-[15px] font-semibold">
          Mis capturas aquí ({active.length})
        </h2>
        {captures.length === 0 && <p className="p-2 text-sm text-ink-3">Aún no capturas nada.</p>}
        <ul className="divide-y divide-line text-sm">
          {captures.map((c) => (
            <li
              key={c.id}
              className={`flex flex-wrap items-center gap-2 p-2 ${c.voidedAt ? "text-ink-3 line-through" : ""}`}
            >
              <span className="font-mono font-semibold">{c.scannedCode}</span>
              <span>{formatQty(c.countedQty)} pzs</span>
              <span className="text-xs text-ink-2">{formatTime(c.countedAt)}</span>
              {c.voidedAt ? (
                <span className="text-xs no-underline">Anulada: {c.voidReason}</span>
              ) : voiding === c.id ? (
                <span className="flex w-full gap-1">
                  <input
                    placeholder="Motivo"
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                    className="h-10 flex-1 rounded-control border border-line-strong px-2"
                  />
                  <button
                    disabled={!reason.trim() || pending}
                    onClick={() =>
                      start(async () => {
                        const res = await voidCountAction({ captureId: c.id, reason });
                        setVoiding(null);
                        setReason("");
                        setMsg(
                          res.ok
                            ? { ok: true, text: `Captura de ${c.scannedCode} anulada.` }
                            : { ok: false, text: res.error.message },
                        );
                        router.refresh();
                      })
                    }
                    className="h-10 rounded bg-hold px-3 font-semibold text-white disabled:opacity-40"
                  >
                    Anular
                  </button>
                </span>
              ) : (
                <button
                  onClick={() => setVoiding(c.id)}
                  className="ml-auto rounded-control border border-hold px-2 py-1 text-xs font-semibold text-hold"
                >
                  Anular
                </button>
              )}
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
