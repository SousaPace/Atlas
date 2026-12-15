"use client";

import { Info } from "lucide-react";
import { useRef, useState } from "react";
import type { SlotPhase } from "@/ui/label-print-slot";
import { uuidv4 } from "@/ui/uuid";
import { browserPrintAction, zebraPrintAction } from "./actions";

export type PrintKind = "browser" | "zebra";

/**
 * idle     nothing in progress
 * sending  waiting for the server (record, or ZPL sent + record): the label stays at rest
 * feeding  the label goes into the slot (OLY-011)
 * done     it is gone; a NEUTRAL notice, never a green check: neither the browser nor the
 *          current socket (write only, no ~HS) can confirm that the label came out
 * failed   the label is back in full; the caller offers a retry
 */
export type PrintStep = "idle" | "sending" | "feeding" | "done" | "failed";

export const printSlotPhase: Record<PrintStep, SlotPhase> = {
  idle: "idle",
  sending: "idle",
  feeding: "feeding",
  done: "done",
  failed: "idle",
};

/**
 * One ticket print, shared by the ticket page and "Crear ticket". Order (unchanged): the print is
 * recorded first and only then printed (BROWSER: window.print; NETWORK_ZPL: the server sends the
 * ZPL and then records). The animation starts only after that: in BROWSER right after
 * window.print returns, so what goes to the print dialog is the label at rest (print CSS also
 * neutralizes the slot). No artificial wait is added.
 */
export function usePrintSequence() {
  const [step, setStep] = useState<PrintStep>("idle");
  const [kind, setKind] = useState<PrintKind>("browser");
  const actionId = useRef<string | null>(null);

  /** null = no answer from the server (the same action id is kept: a retry cannot duplicate). */
  async function print(
    k: PrintKind,
    req: { loadCode: string; expectedVersion: number; reason: string | null },
  ) {
    const request = { clientActionId: (actionId.current ??= uuidv4()), ...req };
    setKind(k);
    setStep("sending");
    try {
      const res = await (k === "browser" ? browserPrintAction : zebraPrintAction)(request);
      actionId.current = null;
      if (!res.ok) {
        setStep("failed");
        return res;
      }
      if (k === "browser") {
        // Print only after the server confirmed the record; window.print blocks until the
        // dialog closes, then the label goes into the slot.
        setTimeout(() => {
          window.print();
          setStep("feeding");
        }, 50);
      } else {
        setStep("feeding");
      }
      return res;
    } catch {
      setStep("failed");
      return null;
    }
  }

  return {
    step,
    kind,
    print,
    busy: step === "sending" || step === "feeding",
    onFed: () => setStep("done"),
    reset: () => setStep("idle"),
    /** A changed request (e.g. a new reprint reason) is a different action. */
    forgetActionId: () => {
      actionId.current = null;
    },
  };
}

/** Shown where the label was once it went into the slot. */
export function PrintDoneNotice({ kind }: { kind: PrintKind }) {
  return (
    <span className="flex max-w-64 flex-col items-center gap-2 text-center text-ink-2">
      <Info size={40} aria-hidden className="text-ink-3" />
      <span className="text-sm font-medium">
        {kind === "browser"
          ? "Enviada al diálogo de impresión. El navegador no confirma si la etiqueta salió: revísala en la impresora."
          : "Enviada a la Zebra. La impresora no confirma si la etiqueta salió: revísala."}
      </span>
    </span>
  );
}
