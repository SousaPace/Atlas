"use client";

import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";
import { confirmShipmentAction, recordConfirmationPrintAction } from "@/app/actions/operations";
import type { ActionResult } from "@/app/lib/action-result";
import { uuidv4 } from "@/ui/uuid";

/**
 * Print the sheet (browser print dialog → the letter printer), then record it; once recorded,
 * whoever may ship closes the shipment (BR-52).
 */
export function ConfirmationActions({
  shipment: s,
  mayShip,
}: {
  shipment: {
    id: string;
    number: string;
    status: string;
    canPrint: boolean;
    canShip: boolean;
    blocker: string | null;
    printedAt: string | null;
    items: { itemId: string; quantity: number }[];
  };
  mayShip: boolean;
}) {
  const router = useRouter();
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, start] = useTransition();
  const ids = useRef<Record<string, string>>({});

  function run(key: string, fn: (id: string) => Promise<ActionResult<unknown>>, ok: string) {
    const clientActionId = (ids.current[key] ??= uuidv4());
    start(async () => {
      try {
        const res = await fn(clientActionId);
        delete ids.current[key];
        if (!res.ok) return setMsg({ ok: false, text: res.error.message });
        setMsg({ ok: true, text: ok });
        router.refresh();
      } catch {
        setMsg({ ok: false, text: "Sin respuesta del servidor. Reintentar es seguro." });
      }
    });
  }

  if (s.status !== "DRAFT") {
    return <p className="font-semibold text-ok">Embarque {s.number} ya salió de planta.</p>;
  }
  return (
    <div className="flex flex-1 flex-wrap items-center gap-2">
      <button
        disabled={pending || !s.canPrint}
        title={s.canPrint ? undefined : (s.blocker ?? undefined)}
        onClick={() => {
          window.print();
          run(
            "print",
            (clientActionId) => recordConfirmationPrintAction({ clientActionId, shipmentId: s.id }),
            "Hoja impresa y registrada.",
          );
        }}
        className="h-12 rounded bg-brand px-4 font-semibold text-brand-ink disabled:opacity-40"
      >
        {s.printedAt ? "Reimprimir hoja" : "Imprimir hoja de confirmación"}
      </button>
      {mayShip && (
        <button
          disabled={pending || !s.canShip}
          title={s.canShip ? undefined : (s.blocker ?? undefined)}
          onClick={() =>
            run(
              "ship",
              (clientActionId) =>
                confirmShipmentAction({
                  clientActionId,
                  shipmentId: s.id,
                  expectedItems: s.items,
                }),
              `Embarque ${s.number} marcado como embarcado.`,
            )
          }
          className="h-12 rounded bg-ok px-4 font-semibold text-white disabled:opacity-40"
        >
          Marcar como embarcado
        </button>
      )}
      {!s.canShip && s.blocker && (
        <span className="text-sm font-semibold text-warn">{s.blocker}</span>
      )}
      {msg && (
        <p
          role={msg.ok ? "status" : "alert"}
          className={`w-full font-semibold ${msg.ok ? "text-ok" : "text-hold"}`}
        >
          {msg.text}
        </p>
      )}
    </div>
  );
}
