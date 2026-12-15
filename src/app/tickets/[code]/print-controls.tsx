"use client";

import { useRouter } from "next/navigation";
import { useState, type ReactNode } from "react";
import { labelFeedMs } from "@/infrastructure/printing/ticket-layout";
import { LabelPrintSlot } from "@/ui/label-print-slot";
import {
  PrintDoneNotice,
  printSlotPhase,
  usePrintSequence,
  type PrintKind,
} from "../print-sequence";

/** Ticket print / reprint on the ticket page, with the print animation (OLY-011). */
export function PrintControls(props: {
  loadCode: string;
  version: number;
  networkPrinter: string | null;
  alreadyPrinted: boolean;
  /** The ticket itself (<TicketLabel/>), drawn inside the print slot. */
  label: ReactNode;
  /** Right column, above the buttons (heading, notices). */
  aside?: ReactNode;
  /** Right column, below the buttons (links, help). */
  footer?: ReactNode;
}) {
  const router = useRouter();
  const seq = usePrintSequence();
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [reason, setReason] = useState("");

  async function run(k: PrintKind) {
    if (props.alreadyPrinted && !reason.trim()) {
      setMsg({ ok: false, text: "Escribe el motivo de la reimpresión." });
      return;
    }
    setMsg(null);
    const res = await seq.print(k, {
      loadCode: props.loadCode,
      expectedVersion: props.version,
      reason: reason.trim() || null,
    });
    if (!res) {
      setMsg({
        ok: false,
        text: "Sin respuesta del servidor. Intenta de nuevo (no se duplicará).",
      });
    } else if (!res.ok) {
      if (res.error.code === "UNAUTHENTICATED") return router.push("/login?expired=1");
      setMsg({ ok: false, text: res.error.message });
      if (res.error.code === "STALE_STATE") router.refresh();
    } else {
      setMsg({
        ok: true,
        text: k === "browser" ? "Impresión registrada." : "Enviado a la Zebra y registrado.",
      });
      router.refresh();
    }
  }

  const failed = seq.step === "failed";
  const main: PrintKind = props.networkPrinter ? "zebra" : "browser";
  return (
    <div className="flex flex-col gap-6 md:flex-row md:items-start print:block">
      <div className="flex w-full flex-col gap-2 md:w-[108mm] md:shrink-0 print:block print:w-auto">
        <LabelPrintSlot
          phase={printSlotPhase[seq.step]}
          durationMs={labelFeedMs()}
          onFed={seq.onFed}
          after={seq.step === "done" && <PrintDoneNotice kind={seq.kind} />}
        >
          {props.label}
        </LabelPrintSlot>
        {seq.step === "done" && (
          <button
            onClick={seq.reset}
            className="self-center text-sm font-semibold text-wait underline print:hidden"
          >
            Ver el ticket otra vez
          </button>
        )}
      </div>
      <div className="flex flex-1 flex-col gap-3 print:hidden">
        {props.aside}
        <div className="flex flex-col gap-2">
          {props.alreadyPrinted && (
            <label className="flex flex-col gap-1 font-semibold">
              Motivo de la reimpresión (obligatorio)
              <input
                value={reason}
                maxLength={200}
                onChange={(e) => {
                  setReason(e.target.value);
                  seq.forgetActionId();
                }}
                placeholder="Ej. etiqueta dañada, ilegible, se perdió"
                className="h-12 rounded-control border border-line-strong px-2"
              />
            </label>
          )}
          {/* With a direct Zebra configured, the main button prints there (no print dialog);
              the browser dialog stays as the fallback. */}
          <button
            disabled={seq.busy}
            onClick={() => run(main)}
            className="h-16 rounded bg-brand text-xl font-semibold text-brand-ink disabled:opacity-60"
          >
            {seq.step === "sending"
              ? props.networkPrinter
                ? "ENVIANDO A LA ZEBRA…"
                : "REGISTRANDO…"
              : seq.step === "feeding"
                ? "IMPRIMIENDO…"
                : failed && seq.kind === main
                  ? "REINTENTAR"
                  : props.alreadyPrinted
                    ? "REIMPRIMIR"
                    : "IMPRIMIR"}
          </button>
          {props.networkPrinter && (
            <>
              <p className="text-sm text-ink-2">Sale directo en {props.networkPrinter}.</p>
              <button
                disabled={seq.busy}
                onClick={() => run("browser")}
                className="h-12 rounded-control border border-line-strong bg-panel font-semibold text-brand disabled:opacity-60"
              >
                {failed && seq.kind === "browser"
                  ? "Reintentar con el navegador"
                  : "Imprimir con el navegador (otra impresora)"}
              </button>
            </>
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
        {props.footer}
      </div>
    </div>
  );
}
