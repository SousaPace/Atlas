"use client";

import { CircleCheck, Info, LoaderCircle, Printer, RotateCcw } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  PRINT_SPEED_IPS,
  TICKET_MM,
  type TicketData,
} from "@/infrastructure/printing/ticket-layout";
import {
  Banner,
  Panel,
  btnPrimary,
  btnSecondary,
  cx,
  inputClass,
  labelClass,
  segItem,
  segmented,
} from "@/ui/kit";
import { LabelPrintSlot, type SlotPhase } from "@/ui/label-print-slot";
import { TicketLabel, type TicketCodes } from "@/ui/ticket-label";

type Mode = "BROWSER" | "NETWORK_ZPL";
type Dpi = 203 | 300;
/** Zebra 105SLPlus print speed range (inches per second) by resolution. */
const IPS_RANGE: Record<Dpi, [number, number]> = { 203: [2, 12], 300: [2, 8] };
/** The current ZPL sends no ^PR, so the printer uses its stored speed (unknown): assumed. */
const ASSUMED_IPS = PRINT_SPEED_IPS;
const LABEL_IN = TICKET_MM.length / 25.4;
const PREP_OPTIONS = [300, 700, 1500];
/** How long the frozen label stays visible after an error before the full preview returns. */
const ERROR_HOLD_MS = 700;
const CONFIRM_MS = 450;

type Step = "idle" | "sending" | "feeding" | "confirming" | "done" | "failing" | "error";

const slotPhase: Record<Step, SlotPhase> = {
  idle: "idle",
  sending: "idle",
  feeding: "feeding",
  confirming: "done",
  done: "done",
  failing: "stopped",
  error: "idle",
};

export function PrintDemo({
  label,
  codes,
  config,
}: {
  label: TicketData;
  codes: TicketCodes;
  config: { mode: Mode; dpi: Dpi };
}) {
  const [mode, setMode] = useState<Mode>(config.mode);
  const [dpi, setDpi] = useState<Dpi>(config.dpi);
  const [ips, setIps] = useState(ASSUMED_IPS);
  const [prepMs, setPrepMs] = useState(PREP_OPTIONS[1]);
  const [outcome, setOutcome] = useState<"ok" | "error">("ok");
  const [step, setStep] = useState<Step>("idle");
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);

  const [min, max] = IPS_RANGE[dpi];
  const speed = Math.min(max, Math.max(min, ips));
  const feedMs = Math.round((LABEL_IN / speed) * 1000);
  const canConfirm = mode === "NETWORK_ZPL";
  const busy =
    step === "sending" || step === "feeding" || step === "confirming" || step === "failing";

  const later = (ms: number, fn: () => void) => timers.current.push(setTimeout(fn, ms));
  const clearTimers = () => {
    timers.current.forEach(clearTimeout);
    timers.current = [];
  };
  useEffect(() => {
    const t = timers;
    return () => t.current.forEach(clearTimeout);
  }, []);

  function fail() {
    clearTimers();
    setStep("failing");
    later(ERROR_HOLD_MS, () => setStep("error"));
  }

  function print() {
    clearTimers();
    setStep("sending");
    later(prepMs, () => {
      setStep("feeding");
      // Simulated printer error halfway through the label (only detectable with NETWORK_ZPL).
      if (canConfirm && outcome === "error") later(feedMs / 2, fail);
    });
  }

  function onFed() {
    setStep("confirming");
    later(canConfirm ? CONFIRM_MS : 0, () => setStep("done"));
  }

  function reset() {
    clearTimers();
    setStep("idle");
  }

  const status: Record<Step, ReactNode> = {
    idle: "Listo para imprimir.",
    sending:
      mode === "NETWORK_ZPL"
        ? "Enviando ZPL a la Zebra…"
        : "Registrando la impresión y abriendo el diálogo…",
    feeding:
      mode === "NETWORK_ZPL"
        ? "Imprimiendo — la Zebra reporta 1 etiqueta pendiente (~HS)…"
        : "Diálogo cerrado: el navegador mandó el trabajo a la cola de Windows…",
    confirming: "Confirmando con la Zebra (0 pendientes, sin error)…",
    done: canConfirm
      ? "Impresa: la Zebra confirmó 0 etiquetas pendientes y ningún error."
      : "Enviada. El navegador no dice si la etiqueta salió: revisa la impresora.",
    failing: "La Zebra reportó un error.",
    error:
      "La Zebra reportó un error (simulado: sin papel / cabezal abierto). No se confirmó la etiqueta.",
  };

  return (
    <div className="flex flex-col gap-4 md:flex-row md:items-start">
      <div className="flex w-full flex-col gap-3 md:w-[118mm] md:shrink-0">
        <div className="flex flex-wrap items-center gap-2">
          {step === "error" ? (
            <button className={cx(btnPrimary, "h-12 flex-1 text-base")} onClick={print}>
              <RotateCcw size={18} aria-hidden /> Reintentar
            </button>
          ) : step === "done" ? (
            <button className={cx(btnSecondary, "h-12 flex-1 text-base")} onClick={reset}>
              <RotateCcw size={18} aria-hidden /> Otra vez
            </button>
          ) : (
            <button
              className={cx(btnPrimary, "h-12 flex-1 text-base")}
              onClick={print}
              disabled={busy}
            >
              {busy ? (
                <LoaderCircle
                  size={18}
                  aria-hidden
                  className="animate-spin motion-reduce:animate-none"
                />
              ) : (
                <Printer size={18} aria-hidden />
              )}
              {busy ? "IMPRIMIENDO…" : "IMPRIMIR"}
            </button>
          )}
          {step === "feeding" && canConfirm && (
            <button className={cx(btnSecondary, "h-12")} onClick={fail}>
              Fallar ahora
            </button>
          )}
        </div>
        {step === "error" ? (
          <Banner tone="critical">{status.error}</Banner>
        ) : (
          <p role="status" aria-live="polite" className="min-h-5 text-sm font-medium text-ink-2">
            {status[step]}
          </p>
        )}
        <LabelPrintSlot
          phase={slotPhase[step]}
          durationMs={feedMs}
          onFed={onFed}
          after={
            step === "done" &&
            (canConfirm ? (
              <span className="flex flex-col items-center gap-2 text-ok" data-print-confirmed>
                <CircleCheck size={72} strokeWidth={1.75} aria-hidden />
                <span className="text-lg font-semibold">Impresa</span>
              </span>
            ) : (
              <span className="flex max-w-60 flex-col items-center gap-2 text-center text-ink-3">
                <Info size={40} aria-hidden />
                <span className="text-sm font-medium">
                  Enviada al diálogo de impresión. Sin confirmación de la impresora.
                </span>
              </span>
            ))
          }
        >
          <TicketLabel t={label} codes={codes} />
        </LabelPrintSlot>
      </div>

      <Panel
        title="Controles de la demo"
        subtitle="Nada de esto registra, guarda ni imprime."
        className="w-full md:flex-1"
        bodyClassName="flex flex-col gap-4 px-3 pb-3"
      >
        <div className={labelClass}>
          Estado disponible
          <div className={segmented}>
            {(["NETWORK_ZPL", "BROWSER"] as const).map((m) => (
              <button
                key={m}
                className={segItem(mode === m)}
                onClick={() => setMode(m)}
                disabled={busy}
              >
                {m === "NETWORK_ZPL" ? "Zebra de red (~HS)" : "Navegador"}
                {config.mode === m && " · hoy"}
              </button>
            ))}
          </div>
          <span className="font-normal">
            {mode === "NETWORK_ZPL"
              ? "Palomita verde solo cuando la Zebra responde 0 pendientes y ningún error."
              : "El navegador no informa nada de la impresora: nunca hay palomita verde."}
          </span>
        </div>

        <div className={labelClass}>
          Resultado simulado
          <div className={segmented}>
            <button className={segItem(outcome === "ok")} onClick={() => setOutcome("ok")}>
              Éxito
            </button>
            <button
              className={segItem(outcome === "error")}
              onClick={() => setOutcome("error")}
              disabled={!canConfirm}
              title={canConfirm ? undefined : "En modo navegador un error no se puede detectar"}
            >
              Error a media etiqueta
            </button>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <label className={labelClass}>
            Resolución
            <select
              className={inputClass}
              value={dpi}
              disabled={busy}
              onChange={(e) => setDpi(Number(e.target.value) as Dpi)}
            >
              <option value={203}>203 dpi (2–12 ips)</option>
              <option value={300}>300 dpi (2–8 ips)</option>
            </select>
          </label>
          <label className={labelClass}>
            Velocidad
            <select
              className={inputClass}
              value={speed}
              disabled={busy}
              onChange={(e) => setIps(Number(e.target.value))}
            >
              {Array.from({ length: max - min + 1 }, (_, i) => min + i).map((v) => (
                <option key={v} value={v}>
                  {v} pulg/s{v === ASSUMED_IPS ? " (supuesta)" : ""}
                </option>
              ))}
            </select>
          </label>
          <label className={labelClass}>
            Preparación / envío
            <select
              className={inputClass}
              value={prepMs}
              disabled={busy}
              onChange={(e) => setPrepMs(Number(e.target.value))}
            >
              {PREP_OPTIONS.map((v) => (
                <option key={v} value={v}>
                  {(v / 1000).toFixed(1)} s
                </option>
              ))}
            </select>
          </label>
          <div className={labelClass}>
            Duración del avance
            <span className="flex h-9 items-center font-mono text-sm text-ink">
              {(feedMs / 1000).toFixed(2)} s
            </span>
          </div>
        </div>
        <p className="text-xs text-ink-3">
          {TICKET_MM.length} mm = {LABEL_IN.toFixed(2)} pulg ÷ {speed} pulg/s ={" "}
          {(feedMs / 1000).toFixed(2)} s. El ZPL actual no manda <code>^PR</code>, así que la Zebra
          usa la velocidad que tenga guardada; {ASSUMED_IPS} pulg/s es un supuesto hasta leerla de
          la impresora.
        </p>
      </Panel>
    </div>
  );
}
