"use client";

import { OctagonX } from "lucide-react";
import { useRef, useState, useSyncExternalStore, useTransition } from "react";
import { loadAtDockAction } from "@/app/actions/operations";
import { SHIPPING_DOCKS } from "@/domain/shipping";
import { ScanInput } from "@/ui/scan-input";
import { uuidv4 } from "@/ui/uuid";

type Result =
  | { ok: true; text: string; detail: string; printHref?: string }
  | {
      ok: false;
      text: string;
      detail?: string;
      wrongTruck?: { loadCode: string; shipmentNumber: string };
    };

const KEY = "atlas.anden";

/** The dock last picked on this device (null on the server or without storage). */
function readSavedDock(): number | null {
  try {
    const saved = Number(localStorage.getItem(KEY));
    return saved >= 1 && saved <= SHIPPING_DOCKS ? saved : null;
  } catch {
    return null;
  }
}
const noSubscribe = () => () => {};

/**
 * Pick the dock once (remembered on this device), then scan every load that goes onto the truck.
 * A load that is not planned for that truck shows a red stop.
 */
export function DockLoader() {
  const saved = useSyncExternalStore(noSubscribe, readSavedDock, () => null);
  const [picked, setPicked] = useState<number | null>(null);
  const dock = picked ?? saved;
  const [result, setResult] = useState<Result | null>(null);
  const [pending, start] = useTransition();
  const ids = useRef<Record<string, string>>({});

  function choose(n: number) {
    setPicked(n);
    setResult(null);
    try {
      localStorage.setItem(KEY, String(n));
    } catch {
      // ignore
    }
  }

  function scan(code: string) {
    if (!dock) return;
    const key = `${dock}:${code}`;
    const clientActionId = (ids.current[key] ??= uuidv4());
    start(async () => {
      try {
        const res = await loadAtDockAction({ clientActionId, dock, loadCode: code });
        delete ids.current[key];
        if (!res.ok) {
          const d = res.error.display;
          return setResult({
            ok: false,
            text: res.error.message,
            wrongTruck:
              d?.kind === "WRONG_TRUCK"
                ? { loadCode: d.loadCode, shipmentNumber: d.shipmentNumber }
                : undefined,
          });
        }
        const r = res.data as {
          shipmentId: string;
          shipmentNumber: string;
          loadCode: string;
          already: boolean;
          done: number;
          total: number;
        };
        setResult({
          ok: true,
          text: r.already ? `${r.loadCode} ya estaba arriba` : `${r.loadCode} arriba ✓`,
          detail: `${r.shipmentNumber}: ${r.done} de ${r.total} cajas${r.done === r.total ? " · ¡completo!" : ""}`,
          printHref: r.done === r.total ? `/embarques/${r.shipmentId}/confirmacion` : undefined,
        });
      } catch {
        setResult({
          ok: false,
          text: "Sin respuesta del servidor. Escanea de nuevo (no se duplica).",
        });
      }
    });
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="grid grid-cols-4 gap-2" role="group" aria-label="Andén">
        {Array.from({ length: SHIPPING_DOCKS }, (_, i) => i + 1).map((n) => (
          <button
            key={n}
            type="button"
            onClick={() => choose(n)}
            aria-pressed={dock === n}
            className={`h-16 rounded-control border text-xl font-bold ${dock === n ? "border-brand bg-brand text-brand-ink" : "border-line-strong bg-panel text-ink"}`}
          >
            Andén {n}
          </button>
        ))}
      </div>
      {dock ? (
        <ScanInput
          label={`Escanear carga que sube al camión del andén ${dock}`}
          onScan={scan}
          disabled={pending}
        />
      ) : (
        <p className="font-semibold text-ink-2">Elige el andén donde estás cargando.</p>
      )}
      {result && !result.ok && result.wrongTruck ? (
        <div
          role="alert"
          className="flex flex-col items-center rounded-card bg-hold p-4 text-center text-white"
        >
          <OctagonX size={36} aria-hidden />
          <p className="mt-2 text-2xl font-bold">NO SUBIR AL CAMIÓN</p>
          <hr className="my-3 w-full border-white/40" />
          <p className="text-sm">Carga escaneada</p>
          <p className="mt-1 font-mono text-2xl font-bold">{result.wrongTruck.loadCode}</p>
          <p className="mt-2 text-lg">
            No pertenece al embarque {result.wrongTruck.shipmentNumber}.
          </p>
        </div>
      ) : (
        result && (
          <div
            role={result.ok ? "status" : "alert"}
            className={`rounded-card border-2 p-4 text-center ${result.ok ? "border-ok bg-ok-bg text-ok" : "border-hold bg-hold text-white"}`}
          >
            <p className="text-2xl font-bold">{result.ok ? result.text : "✗ " + result.text}</p>
            {result.detail && <p className="mt-1 text-lg font-semibold">{result.detail}</p>}
            {result.ok && result.printHref && (
              <a
                href={result.printHref}
                className="mt-3 inline-block rounded bg-brand px-5 py-3 text-lg font-semibold text-brand-ink"
              >
                Imprimir hoja y marcar embarcado
              </a>
            )}
          </div>
        )
      )}
    </div>
  );
}
