"use client";

import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";
import { uuidv4 } from "@/ui/uuid";
import { browserPrintAction, zebraPrintAction } from "../actions";

export function PrintControls(props: {
  loadCode: string;
  version: number;
  networkPrinter: string | null;
  alreadyPrinted: boolean;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const actionId = useRef<string | null>(null);
  const [reason, setReason] = useState("");

  function run(kind: "browser" | "zebra") {
    if (props.alreadyPrinted && !reason.trim()) {
      setMsg({ ok: false, text: "Escribe el motivo de la reimpresión." });
      return;
    }
    const request = {
      clientActionId: (actionId.current ??= uuidv4()),
      loadCode: props.loadCode,
      expectedVersion: props.version,
      reason: reason.trim() || null,
    };
    start(async () => {
      try {
        const res = await (kind === "browser" ? browserPrintAction : zebraPrintAction)(request);
        if (!res.ok) {
          actionId.current = null;
          if (res.error.code === "UNAUTHENTICATED") return router.push("/login?expired=1");
          setMsg({ ok: false, text: res.error.message });
          if (res.error.code === "STALE_STATE") router.refresh();
          return;
        }
        actionId.current = null;
        setMsg({
          ok: true,
          text: kind === "browser" ? "Impresión registrada." : "Enviado a la Zebra y registrado.",
        });
        router.refresh();
        // Print only after the server confirmed the record.
        if (kind === "browser") setTimeout(() => window.print(), 50);
      } catch {
        setMsg({
          ok: false,
          text: "Sin respuesta del servidor. Intenta de nuevo (no se duplicará).",
        });
      }
    });
  }

  return (
    <div className="flex flex-col gap-2">
      {props.alreadyPrinted && (
        <label className="flex flex-col gap-1 font-semibold">
          Motivo de la reimpresión (obligatorio)
          <input
            value={reason}
            maxLength={200}
            onChange={(e) => {
              setReason(e.target.value);
              actionId.current = null;
            }}
            placeholder="Ej. etiqueta dañada, ilegible, se perdió"
            className="h-12 rounded-control border border-line-strong px-2"
          />
        </label>
      )}
      <button
        disabled={pending}
        onClick={() => run("browser")}
        className="h-16 rounded bg-brand text-xl font-semibold text-brand-ink disabled:opacity-60"
      >
        {pending ? "REGISTRANDO…" : props.alreadyPrinted ? "REIMPRIMIR" : "IMPRIMIR"}
      </button>
      {props.networkPrinter && (
        <button
          disabled={pending}
          onClick={() => run("zebra")}
          className="h-14 rounded-control border border-line-strong bg-panel text-lg font-semibold text-brand disabled:opacity-60"
        >
          Enviar directo a Zebra ({props.networkPrinter})
        </button>
      )}
      {msg && (
        <p
          role="status"
          className={`rounded-control border p-2 font-semibold ${msg.ok ? "border-ok/30 bg-ok-bg text-ok" : "border-hold/30 bg-hold-bg text-hold"}`}
        >
          {msg.text}
        </p>
      )}
    </div>
  );
}
