"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";
import { registerReturnAction, returnCandidatesAction } from "@/app/actions/operations";
import { formatDateTime, formatQty } from "@/ui/format";
import { ScanInput } from "@/ui/scan-input";
import { uuidv4 } from "@/ui/uuid";

type Candidates = {
  code: string;
  partNumber: string;
  shopOrder: string;
  items: {
    itemId: string;
    shipmentNumber: string;
    customer: string | null;
    shippedAt: string | null;
    shipped: number;
    returned: number;
    available: number;
  }[];
};

/** Quality receives returned pieces: scan the original load, pick the shipment, quantity and reason. */
export function ReturnForm() {
  const router = useRouter();
  const [c, setC] = useState<Candidates | null>(null);
  const [itemId, setItemId] = useState("");
  const [qty, setQty] = useState("");
  const [reason, setReason] = useState<"" | "RMA" | "PHYSICAL_EXCHANGE" | "OTHER">("");
  const [notes, setNotes] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const id = useRef<string | null>(null);

  const item = c?.items.find((i) => i.itemId === itemId);
  const n = Number(qty);
  const invalid = !item
    ? "Elige el embarque."
    : !Number.isInteger(n) || n < 1 || n > item.available
      ? `Cantidad entre 1 y ${item.available}.`
      : !reason
        ? "Elige el motivo."
        : null;

  function reset() {
    setC(null);
    setItemId("");
    setQty("");
    setReason("");
    setNotes("");
    setError(null);
    id.current = null;
  }

  if (created) {
    return (
      <div className="flex flex-col gap-2">
        <p className="rounded-control border border-ok/30 bg-ok-bg p-3 text-lg font-semibold text-ok">
          ✓ Devolución registrada como <span className="font-mono">{created}</span>. Queda en HOLD
          hasta tu disposición y necesita su ticket (Cycle Counter).
        </p>
        <div className="grid grid-cols-2 gap-2">
          <Link
            href={`/piso/carga/${created}`}
            className="flex h-14 items-center justify-center rounded bg-brand font-semibold text-brand-ink"
          >
            Ver carga
          </Link>
          <button
            onClick={() => {
              setCreated(null);
              reset();
            }}
            className="h-14 rounded-control border border-line-strong font-semibold"
          >
            Otra devolución
          </button>
        </div>
      </div>
    );
  }

  return (
    <section
      className="flex flex-col gap-3 rounded-card border border-line bg-panel p-3 shadow-card"
      aria-live="polite"
    >
      {error && (
        <p
          role="alert"
          className="rounded-control border border-hold/30 bg-hold-bg p-2 font-semibold text-hold"
        >
          {error}
        </p>
      )}
      {!c ? (
        <ScanInput
          label="Escanea la carga ORIGINAL que se embarcó"
          disabled={pending}
          onScan={(code) =>
            start(async () => {
              const res = await returnCandidatesAction(code);
              if (!res.ok) return setError(res.error.message);
              setError(null);
              setC(res.data as Candidates);
            })
          }
        />
      ) : (
        <>
          <div className="font-semibold">
            <span className="font-mono text-lg font-semibold">{c.code}</span> · {c.partNumber} · SO{" "}
            {c.shopOrder}
          </div>
          {c.items.length === 0 ? (
            <p className="font-semibold text-hold">
              Esta carga no tiene embarques cerrados; no hay nada que devolver.
            </p>
          ) : (
            <>
              <fieldset className="flex flex-col gap-1">
                <legend className="text-sm font-semibold text-ink-2">Embarque de origen</legend>
                {c.items.map((i) => (
                  <label
                    key={i.itemId}
                    className={`flex items-center gap-2 rounded-control border p-2 ${itemId === i.itemId ? "border-accent bg-selected ring-1 ring-accent" : "border-line"} ${i.available === 0 ? "opacity-50" : ""}`}
                  >
                    <input
                      type="radio"
                      name="item"
                      disabled={i.available === 0}
                      checked={itemId === i.itemId}
                      onChange={() => {
                        setItemId(i.itemId);
                        id.current = null;
                      }}
                    />
                    <span>
                      <b>{i.shipmentNumber}</b> {i.customer && `· ${i.customer}`} · embarcadas{" "}
                      {formatQty(i.shipped)} · devueltas {formatQty(i.returned)} ·{" "}
                      <b>disponibles {formatQty(i.available)}</b>
                      {i.shippedAt && (
                        <span className="block text-xs text-ink-2">
                          {formatDateTime(i.shippedAt)}
                        </span>
                      )}
                    </span>
                  </label>
                ))}
              </fieldset>
              <div className="grid gap-2 sm:grid-cols-2">
                <label className="flex flex-col gap-1 font-semibold">
                  Piezas devueltas
                  <input
                    inputMode="numeric"
                    value={qty}
                    onChange={(e) => {
                      setQty(e.target.value.replace(/\D/g, ""));
                      id.current = null;
                    }}
                    className="h-14 rounded-control border border-line-strong px-3 text-2xl font-semibold"
                  />
                </label>
                <label className="flex flex-col gap-1 font-semibold">
                  Motivo
                  <select
                    value={reason}
                    onChange={(e) => {
                      setReason(e.target.value as typeof reason);
                      id.current = null;
                    }}
                    className="h-14 rounded-control border border-line-strong bg-panel px-2 text-lg"
                  >
                    <option value="">— Elige —</option>
                    <option value="RMA">RMA</option>
                    <option value="PHYSICAL_EXCHANGE">Cambio físico</option>
                    <option value="OTHER">Otro</option>
                  </select>
                </label>
              </div>
              <label className="flex flex-col gap-1 font-semibold">
                Notas
                <textarea
                  value={notes}
                  maxLength={1000}
                  rows={2}
                  onChange={(e) => {
                    setNotes(e.target.value);
                    id.current = null;
                  }}
                  className="rounded-control border border-line-strong p-2"
                />
              </label>
              {invalid && itemId && <p className="font-semibold text-hold">{invalid}</p>}
              <div className="grid grid-cols-2 gap-2">
                <button
                  onClick={reset}
                  disabled={pending}
                  className="h-14 rounded-control border border-line-strong font-semibold"
                >
                  CANCELAR
                </button>
                <button
                  disabled={pending || !!invalid}
                  onClick={() => {
                    const request = {
                      clientActionId: (id.current ??= uuidv4()),
                      shipmentItemId: itemId,
                      quantity: n,
                      reason,
                      notes: notes || null,
                    };
                    start(async () => {
                      try {
                        const res = await registerReturnAction(request);
                        if (!res.ok) {
                          id.current = null;
                          return setError(res.error.message);
                        }
                        setCreated((res.data as { returnLoadCode: string }).returnLoadCode);
                        router.refresh();
                      } catch {
                        setError(
                          "Sin respuesta del servidor. Reintentar es seguro: no se duplicará.",
                        );
                      }
                    });
                  }}
                  className="h-14 rounded bg-ok font-semibold text-white disabled:opacity-40"
                >
                  {pending ? "REGISTRANDO…" : "REGISTRAR DEVOLUCIÓN"}
                </button>
              </div>
            </>
          )}
        </>
      )}
    </section>
  );
}
