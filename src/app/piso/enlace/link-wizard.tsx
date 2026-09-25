"use client";

import Link from "next/link";
import { useRef, useState, useTransition } from "react";
import type { LoadView } from "@/application/queries/load-view";
import { linkAction, previewLoadAction } from "@/app/actions/operations";
import { formatQty } from "@/ui/format";
import { ScanInput } from "@/ui/scan-input";
import { StatusBadge } from "@/ui/status-badge";
import { uuidv4 } from "@/ui/uuid";

type Step = "scanA" | "qty" | "scanB" | "confirm" | "done";

function Summary({ v, title }: { v: LoadView; title: string }) {
  return (
    <div className="rounded border-2 border-ink bg-panel p-3">
      <div className="text-xs font-bold uppercase text-ink-2">{title}</div>
      <div className="flex items-center justify-between gap-2">
        <span className="font-mono text-xl font-black">{v.displayCode}</span>
        <StatusBadge status={v.status} />
      </div>
      <div className="text-sm">
        {v.partNumber} · {v.currentStep?.label ?? "—"} · <b>{formatQty(v.quantity)} pzs</b>
      </div>
    </div>
  );
}

/** Scan A → quantity → scan B → confirm. The server re-validates everything (BR-03, BR-25). */
export function LinkWizard() {
  const [step, setStep] = useState<Step>("scanA");
  const [a, setA] = useState<LoadView | null>(null);
  const [b, setB] = useState<LoadView | null>(null);
  const [qty, setQty] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [network, setNetwork] = useState(false);
  const [pending, start] = useTransition();
  const actionId = useRef<string | null>(null);

  function reset() {
    setStep("scanA");
    setA(null);
    setB(null);
    setQty("");
    setError(null);
    setDone(null);
    setNetwork(false);
    actionId.current = null;
  }

  function load(code: string, which: "A" | "B") {
    setError(null);
    start(async () => {
      const res = await previewLoadAction(code);
      if (!res.ok) return setError(res.error.message);
      if (which === "A") {
        setA(res.data);
        setQty(String(res.data.quantity));
        setStep("qty");
      } else {
        if (res.data.code === a?.code)
          return setError("Es la misma carga. Escanea la carga DESTINO.");
        setB(res.data);
        setStep("confirm");
        actionId.current = uuidv4();
      }
    });
  }

  function confirm() {
    if (!a || !b) return;
    const request = {
      clientActionId: (actionId.current ??= uuidv4()),
      sourceCode: a.code,
      sourceVersion: a.version,
      targetCode: b.code,
      targetVersion: b.version,
      quantity: Number(qty),
    };
    start(async () => {
      try {
        const res = await linkAction(request);
        setNetwork(false);
        if (!res.ok) {
          actionId.current = null;
          return setError(res.error.message);
        }
        const r = res.data as {
          target: { code: string; quantity: number; revision: number };
          source: { code: string; quantity: number; closed: boolean };
        };
        setDone(
          `${r.target.code}-m${r.target.revision} ahora tiene ${formatQty(r.target.quantity)} piezas. ` +
            (r.source.closed
              ? `${r.source.code} quedó vacía (cerrada, con su historial).`
              : `${r.source.code} conserva ${formatQty(r.source.quantity)}.`),
        );
        setStep("done");
      } catch {
        setNetwork(true); // same id on retry: cannot duplicate
      }
    });
  }

  const n = Number(qty);
  const qtyError =
    a && (!Number.isInteger(n) || n < 1 || n > a.quantity) ? `Entre 1 y ${a.quantity}.` : null;

  return (
    <div className="flex flex-col gap-3" aria-live="polite">
      <ol className="flex gap-1 text-xs font-bold uppercase">
        {["1 Origen", "2 Cantidad", "3 Destino", "4 Confirmar"].map((t, i) => (
          <li
            key={t}
            className={`flex-1 rounded px-1 py-1 text-center ${["scanA", "qty", "scanB", "confirm"].indexOf(step) >= i || step === "done" ? "bg-brand text-brand-ink" : "bg-line text-ink-2"}`}
          >
            {t}
          </li>
        ))}
      </ol>

      {error && (
        <p role="alert" className="rounded border-2 border-hold bg-hold-bg p-3 font-bold text-hold">
          {error}
        </p>
      )}

      {step === "scanA" && (
        <ScanInput
          label="Escanea la carga ORIGEN (de donde salen piezas)"
          onScan={(c) => load(c, "A")}
          disabled={pending}
        />
      )}

      {a && step !== "scanA" && <Summary v={a} title="Origen (A)" />}

      {step === "qty" && a && (
        <div className="flex flex-col gap-2">
          <label className="flex flex-col gap-1 font-semibold">
            Piezas que pasan a la carga destino
            <input
              autoFocus
              inputMode="numeric"
              value={qty}
              onChange={(e) => setQty(e.target.value.replace(/\D/g, ""))}
              className="h-16 rounded border-2 border-ink px-3 text-3xl font-black"
            />
          </label>
          {qtyError && <p className="font-bold text-hold">{qtyError}</p>}
          <button
            disabled={!!qtyError}
            onClick={() => setStep("scanB")}
            className="h-16 rounded bg-brand text-lg font-black text-brand-ink disabled:opacity-40"
          >
            SIGUIENTE: ESCANEAR DESTINO
          </button>
        </div>
      )}

      {step === "scanB" && (
        <ScanInput
          label="Escanea la carga DESTINO (conserva su Load ID)"
          onScan={(c) => load(c, "B")}
          disabled={pending}
        />
      )}

      {b && (step === "confirm" || step === "done") && <Summary v={b} title="Destino (B)" />}

      {step === "confirm" && a && b && (
        <div className="flex flex-col gap-2 rounded border-2 border-ink bg-panel p-3">
          <p className="font-semibold">
            Pasar <b>{formatQty(n)}</b> piezas de <b>{a.code}</b> (queda {formatQty(a.quantity - n)}
            ) a <b>{b.code}</b> (quedará {formatQty(b.quantity + n)}).
          </p>
          <p className="text-sm text-ink-2">
            Ambas cargas conservan su ID e historial; el enlace queda en la genealogía.
          </p>
          {network && (
            <p className="font-bold text-warn">Sin respuesta del servidor. Reintentar es seguro.</p>
          )}
          <div className="grid grid-cols-2 gap-2">
            <button
              onClick={reset}
              disabled={pending}
              className="h-16 rounded border-2 border-ink text-lg font-bold"
            >
              CANCELAR
            </button>
            <button
              onClick={confirm}
              disabled={pending}
              className="h-16 rounded bg-ok text-lg font-black text-white disabled:opacity-60"
            >
              {pending ? "ENVIANDO…" : network ? "REINTENTAR" : "CONFIRMAR ENLACE"}
            </button>
          </div>
        </div>
      )}

      {step === "done" && done && (
        <>
          <p className="rounded border-2 border-ok bg-ok-bg p-3 text-lg font-bold text-ok">
            ✓ Enlace registrado. {done}
          </p>
          <button
            onClick={reset}
            className="h-16 rounded bg-brand text-lg font-black text-brand-ink"
          >
            NUEVO ENLACE
          </button>
        </>
      )}

      <Link href="/piso" className="text-center font-semibold text-wait underline">
        Volver a escanear cargas
      </Link>
    </div>
  );
}
