"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";
import type { ShipmentDetail } from "@/application/queries/operations";
import {
  addShipmentItemAction,
  cancelShipmentAction,
  confirmShipmentAction,
  previewLoadAction,
  removeShipmentItemAction,
} from "@/app/actions/operations";
import type { ActionResult } from "@/app/lib/action-result";
import { shipmentReadiness } from "@/domain/shipping";
import { formatMoney, formatQty, formatTime } from "@/ui/format";
import { ScanInput } from "@/ui/scan-input";
import { uuidv4 } from "@/ui/uuid";

export function ShipmentEditor({ shipment: s }: { shipment: ShipmentDetail }) {
  const router = useRouter();
  const draft = s.status === "DRAFT";
  const ready = shipmentReadiness(s.items, s.confirmationPrintedAt);
  const [scanned, setScanned] = useState<{ code: string; quantity: number } | null>(null);
  const [qty, setQty] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [pending, start] = useTransition();
  const ids = useRef<Record<string, string>>({});

  /** Stable id per intended action; kept on network errors so retries never duplicate. */
  function run(
    key: string,
    fn: (clientActionId: string) => Promise<ActionResult<unknown>>,
    ok: string,
    after?: () => void,
  ) {
    const clientActionId = (ids.current[key] ??= uuidv4());
    start(async () => {
      try {
        const res = await fn(clientActionId);
        delete ids.current[key];
        if (!res.ok) return setMsg({ ok: false, text: res.error.message });
        setMsg({ ok: true, text: ok });
        after?.();
        router.refresh();
      } catch {
        setMsg({
          ok: false,
          text: "Sin respuesta del servidor. Reintentar es seguro: no se duplicará.",
        });
      }
    });
  }

  return (
    <div className="flex flex-col gap-3" aria-live="polite">
      {msg && (
        <p
          role={msg.ok ? "status" : "alert"}
          className={`rounded-control border p-2 font-semibold ${msg.ok ? "border-ok/30 bg-ok-bg text-ok" : "border-hold/30 bg-hold-bg text-hold"}`}
        >
          {msg.text}
        </p>
      )}

      {draft && (
        <section className="flex flex-col gap-2 rounded-card border border-line bg-panel p-3 shadow-card">
          {!scanned ? (
            <ScanInput
              label="Escanear carga en almacén para agregar"
              autoFocus
              disabled={pending}
              onScan={(code) =>
                start(async () => {
                  const res = await previewLoadAction(code);
                  if (!res.ok) return setMsg({ ok: false, text: res.error.message });
                  setScanned({ code: res.data.code, quantity: res.data.quantity });
                  setQty(String(res.data.quantity));
                  setMsg(null);
                })
              }
            />
          ) : (
            <div className="flex flex-wrap items-end gap-2">
              <div className="font-mono text-lg font-semibold">{scanned.code}</div>
              <label className="flex flex-col text-xs font-medium text-ink-3">
                Piezas a embarcar (en almacén: {formatQty(scanned.quantity)})
                <input
                  autoFocus
                  inputMode="numeric"
                  value={qty}
                  onChange={(e) => setQty(e.target.value.replace(/\D/g, ""))}
                  className="h-12 w-40 rounded-control border border-line-strong px-2 text-xl font-semibold"
                />
              </label>
              <button
                disabled={pending || !Number(qty)}
                onClick={() =>
                  run(
                    `add-${scanned.code}-${qty}`,
                    (clientActionId) =>
                      addShipmentItemAction({
                        clientActionId,
                        shipmentId: s.id,
                        loadCode: scanned.code,
                        quantity: Number(qty),
                      }),
                    `${scanned.code}: ${qty} piezas en el embarque.`,
                    () => setScanned(null),
                  )
                }
                className="h-12 rounded bg-ok px-4 font-semibold text-white disabled:opacity-50"
              >
                AGREGAR
              </button>
              <button
                onClick={() => setScanned(null)}
                className="h-12 rounded-control border border-line-strong px-3 font-semibold"
              >
                Cancelar
              </button>
              {Number(qty) > 0 && Number(qty) < scanned.quantity && (
                <p className="w-full text-sm text-ink-2">
                  Embarque parcial: la carga conserva {formatQty(scanned.quantity - Number(qty))}{" "}
                  piezas en almacén.
                </p>
              )}
            </div>
          )}
        </section>
      )}

      <div className="overflow-x-auto rounded-control border border-line bg-panel">
        <table className="w-full text-sm">
          <thead>
            <tr className="bg-surface-2 text-left text-xs font-semibold text-ink-3">
              <th className="px-2 py-1">Carga</th>
              <th className="px-2 py-1">PN</th>
              <th className="px-2 py-1">SO</th>
              <th className="px-2 py-1 text-right">Piezas</th>
              <th className="px-2 py-1">En el camión</th>
              {draft ? (
                <th className="px-2 py-1 text-right">En almacén</th>
              ) : (
                <th className="px-2 py-1 text-right">Precio / Valor</th>
              )}
              {!draft && <th className="px-2 py-1 text-right">Devueltas</th>}
              {draft && <th />}
            </tr>
          </thead>
          <tbody>
            {s.items.length === 0 && (
              <tr>
                <td colSpan={7} className="p-3 text-ink-3">
                  Sin partidas.
                </td>
              </tr>
            )}
            {s.items.map((i) => (
              <tr key={i.id} className="border-b border-line">
                <td className="px-2 py-1 font-mono font-semibold">{i.loadCode}</td>
                <td className="px-2 py-1">{i.partNumber}</td>
                <td className="px-2 py-1">{i.shopOrder}</td>
                <td className="px-2 py-1 text-right font-semibold">{formatQty(i.quantity)}</td>
                <td className={`px-2 py-1 ${i.loadedAt ? "font-semibold text-ok" : "text-ink-3"}`}>
                  {i.loadedAt ? `✓ ${formatTime(i.loadedAt)}` : "pendiente"}
                </td>
                {draft ? (
                  <td
                    className={`px-2 py-1 text-right ${i.quantity > i.loadStock || !i.loadInWarehouse ? "font-semibold text-hold" : ""}`}
                  >
                    {formatQty(i.loadStock)}
                    {!i.loadInWarehouse && " (fuera de almacén)"}
                  </td>
                ) : (
                  <td className="px-2 py-1 text-right">
                    {i.unitPrice !== null
                      ? `$${formatMoney(i.unitPrice)} / $${formatMoney(i.value ?? 0)}`
                      : "—"}
                  </td>
                )}
                {!draft && (
                  <td className="px-2 py-1 text-right">
                    {i.returned ? formatQty(i.returned) : "—"}
                  </td>
                )}
                {draft && (
                  <td className="px-2 py-1 text-right">
                    <button
                      disabled={pending}
                      onClick={() =>
                        run(
                          `rm-${i.id}`,
                          (clientActionId) =>
                            removeShipmentItemAction({
                              clientActionId,
                              shipmentId: s.id,
                              itemId: i.id,
                            }),
                          `${i.loadCode} quitada del embarque.`,
                        )
                      }
                      className="rounded-control border border-hold px-2 py-1 text-xs font-semibold text-hold"
                    >
                      Quitar
                    </button>
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {draft && (
        <section className="flex flex-wrap items-center gap-3 rounded-card border border-line bg-panel p-3 shadow-card">
          <span className="font-semibold">
            Andén: {ready.loaded} de {ready.total} cargas escaneadas en el camión
            {s.confirmationPrintedAt
              ? ` · hoja impresa ${formatTime(s.confirmationPrintedAt)}`
              : " · hoja sin imprimir"}
          </span>
          {ready.canPrint && (
            <Link
              href={`/embarques/${s.id}/confirmacion`}
              className="rounded bg-brand px-3 py-2 text-sm font-semibold text-brand-ink"
            >
              {s.confirmationPrintedAt
                ? "Reimprimir hoja de confirmación"
                : "Imprimir hoja de confirmación"}
            </Link>
          )}
          {ready.blocker && (
            <span className="w-full text-sm font-semibold text-warn">{ready.blocker}</span>
          )}
        </section>
      )}

      {draft && (
        <div className="flex flex-wrap gap-2">
          {!confirming ? (
            <>
              <button
                disabled={pending || !ready.canShip}
                title={ready.blocker ?? undefined}
                onClick={() => setConfirming(true)}
                className="h-16 flex-1 rounded bg-ok px-4 text-lg font-semibold text-white disabled:opacity-40"
              >
                CERRAR EMBARQUE (SALIDA DE PLANTA)
              </button>
              <button
                disabled={pending}
                onClick={() =>
                  run(
                    "cancel",
                    (clientActionId) => cancelShipmentAction({ clientActionId, shipmentId: s.id }),
                    "Embarque cancelado.",
                  )
                }
                className="h-16 rounded-control border border-hold/30 px-4 font-semibold text-hold"
              >
                Cancelar borrador
              </button>
            </>
          ) : (
            <div className="flex w-full flex-col gap-2 rounded-card border border-line bg-panel p-3 shadow-card">
              <p className="font-semibold">
                Confirmas la salida de {formatQty(s.items.reduce((a, i) => a + i.quantity, 0))}{" "}
                piezas en {s.items.length} partidas. Es definitiva (FOB) y se congela el precio de
                hoy.
              </p>
              <div className="grid grid-cols-2 gap-2">
                <button
                  onClick={() => setConfirming(false)}
                  disabled={pending}
                  className="h-14 rounded-control border border-line-strong font-semibold"
                >
                  VOLVER
                </button>
                <button
                  disabled={pending}
                  onClick={() =>
                    run(
                      "confirm",
                      (clientActionId) =>
                        confirmShipmentAction({
                          clientActionId,
                          shipmentId: s.id,
                          expectedItems: s.items.map((i) => ({
                            itemId: i.id,
                            quantity: i.quantity,
                          })),
                        }),
                      `Embarque ${s.number} cerrado.`,
                      () => setConfirming(false),
                    )
                  }
                  className="h-14 rounded bg-ok font-semibold text-white disabled:opacity-60"
                >
                  {pending ? "CERRANDO…" : "CONFIRMAR SALIDA"}
                </button>
              </div>
            </div>
          )}
        </div>
      )}
      <Link href="/embarques" className="text-sm text-wait underline">
        Volver a embarques
      </Link>
    </div>
  );
}
