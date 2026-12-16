"use client";

import { useRouter } from "next/navigation";
import Link from "next/link";
import { useRef, useState, useTransition } from "react";
import type { TicketInfo } from "@/application/tickets";
import type { TicketCodes } from "@/ui/ticket-label";
import { cleanScannedText, fixScannedText } from "@/domain/ids";
import { uuidv4 } from "@/ui/uuid";
import { isShipStep, SHIP_PROCESS_CODE } from "@/domain/load/snapshot";
import { createLoadAction, ticketForPrintAction } from "../actions";
import {
  PrintDoneNotice,
  printSlotPhase,
  usePrintSequence,
  type PrintKind,
} from "../print-sequence";
import { TicketPreview } from "./ticket-preview";

/** BR-54: production steps → warehouse entry → 42SH000 SHIP at the dock. */
function productRouteText(codes: string[]): string {
  const production = codes.filter((c) => !isShipStep({ processCode: c }));
  const ship = codes.some((c) => isShipStep({ processCode: c }));
  return [
    ...production,
    "Entrada a almacén",
    ...(ship ? [`${SHIP_PROCESS_CODE} (en el andén)`] : []),
  ].join(" → ");
}

type Product = { partNumber: string; description: string; route: string[] };

/** Max gap between two keys of one scan. Scanners type every few ms; people take 100 ms or more. */
const SCAN_KEY_GAP_MS = 60;

type Printer = { printedBy: string; initialPrintedAt: string; timeZone: string };

export function CreateTicketForm({
  products,
  printer,
  sampleCodes,
  printKind,
}: {
  products: Product[];
  printer: Printer;
  /** QR / Code 128 of SAMPLE_LOAD_CODE for the preview (generated on the server). */
  sampleCodes: TicketCodes;
  /** How tickets print here (system_config.printing): browser dialog or network Zebra. */
  printKind: PrintKind;
}) {
  const router = useRouter();
  const [partNumber, setPartNumber] = useState("");
  const [partChecked, setPartChecked] = useState(false); // after Enter/blur: show "not found"
  const [shopOrder, setShopOrder] = useState("");
  const [quantity, setQuantity] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [network, setNetwork] = useState(false);
  const [pending, start] = useTransition();
  const actionId = useRef<string | null>(null);
  const partRef = useRef<HTMLInputElement>(null);
  const qtyRef = useRef<HTMLInputElement>(null);
  /**
   * Shop-order labels can carry more than the number: the scanner types "456", a separator
   * (Tab or Enter) and then extra data ("1"). Everything after the separator arrives in the same
   * burst (a few ms per key; a person types far slower), so it is dropped instead of landing in
   * the part number. `at` = time of the last key of the burst.
   */
  const soScanTail = useRef<{ active: boolean; at: number }>({ active: false, at: 0 });
  const seq = usePrintSequence();
  /** Last load created here: its ticket is printed on this same screen. */
  const [created, setCreated] = useState<string | null>(null);
  const [printed, setPrinted] = useState<{ info: TicketInfo; codes: TicketCodes } | null>(null);
  /** The load exists but its ticket was not printed: the button retries ONLY the print. */
  const [printError, setPrintError] = useState<string | null>(null);

  // Typed or scanned: match the catalog ignoring case so a scanner in lowercase still resolves.
  const typedPart = cleanScannedText(partNumber).toUpperCase();
  const product = products.find((p) => p.partNumber.toUpperCase() === typedPart);

  // Any edit makes it a different request → new id.
  const touch = () => {
    actionId.current = null;
    setError(null);
    setNetwork(false);
    // Typing the next load brings the preview back (the last ticket stays one click away).
    if (!seq.busy) {
      setPrinted(null);
      setPrintError(null);
      seq.reset();
    }
  };

  /** Prints the ticket of a load created here (record first, then print, as on the ticket page). */
  async function printTicket(code: string) {
    let ticket = printed;
    if (!ticket || ticket.info.loadCode !== code) {
      const t = await ticketForPrintAction(code);
      if (!t.ok) {
        if (t.error.code === "UNAUTHENTICATED") return router.push("/login?expired=1");
        setPrintError(
          `Carga ${code} creada, pero no se pudo preparar su ticket: ${t.error.message}`,
        );
        return;
      }
      ticket = t.data;
      setPrinted(ticket);
    }
    const res = await seq.print(printKind, {
      loadCode: code,
      expectedVersion: ticket.info.version,
      reason: null,
    });
    if (!res) {
      setPrintError(
        `Carga ${code} creada. Sin respuesta al registrar la impresión: presiona REINTENTAR IMPRESIÓN (no se duplicará).`,
      );
    } else if (!res.ok) {
      if (res.error.code === "UNAUTHENTICATED") return router.push("/login?expired=1");
      setPrintError(`Carga ${code} creada, pero su ticket no se imprimió: ${res.error.message}`);
    } else {
      setPrintError(null);
    }
  }

  function submit(e?: React.FormEvent) {
    e?.preventDefault();
    if (pending || seq.busy) return;
    if (printError && created) {
      start(() => printTicket(created));
      return;
    }
    const qty = Number(quantity);
    if (
      !cleanScannedText(shopOrder) ||
      !cleanScannedText(partNumber) ||
      !Number.isInteger(qty) ||
      qty < 1
    ) {
      setError("Completa Shop Order, número de parte y una cantidad mayor a cero.");
      return;
    }
    if (!product) {
      setError(
        `El número de parte ${cleanScannedText(partNumber)} no existe o no tiene ruta vigente.`,
      );
      partRef.current?.focus();
      return;
    }
    const request = {
      clientActionId: (actionId.current ??= uuidv4()),
      partNumber: product.partNumber,
      shopOrderNumber: cleanScannedText(shopOrder),
      quantity: qty,
    };
    start(async () => {
      try {
        const res = await createLoadAction(request);
        if (res.ok) {
          actionId.current = null; // the next submit is a new load
          setCreated(res.data.code);
          setPrinted(null);
          await printTicket(res.data.code);
        } else if (res.error.code === "UNAUTHENTICATED") {
          router.push("/login?expired=1");
        } else {
          actionId.current = null;
          setError(res.error.message);
        }
      } catch {
        setNetwork(true); // keep the same id: retry cannot create a duplicate load
      }
    });
  }

  return (
    <div className="flex flex-col gap-6 lg:flex-row lg:items-start print:block">
      <form
        onSubmit={submit}
        className="flex min-w-0 flex-1 flex-col gap-4 rounded-card border border-line bg-panel p-4 shadow-card print:hidden"
      >
        <label className="flex flex-col gap-1 font-semibold">
          Shop Order (escanear o escribir)
          <input
            value={shopOrder}
            onChange={(e) => {
              setShopOrder(fixScannedText(e.target.value));
              touch();
            }}
            onKeyDown={(e) => {
              // HID scanners end with Enter (or Tab): jump to part number instead of submitting,
              // and drop whatever the same scan still types (see soScanTail).
              if (e.key === "Enter" || (e.key === "Tab" && !e.shiftKey)) {
                e.preventDefault();
                setShopOrder(cleanScannedText(shopOrder));
                soScanTail.current = { active: true, at: e.timeStamp };
                partRef.current?.focus();
              }
            }}
            maxLength={60}
            autoComplete="off"
            autoFocus
            className="h-14 rounded-control border border-line-strong px-3 font-mono text-lg"
            required
          />
        </label>
        <label className="flex flex-col gap-1 font-semibold">
          Número de parte (escanear o escribir)
          <input
            ref={partRef}
            value={partNumber}
            onChange={(e) => {
              setPartNumber(fixScannedText(e.target.value));
              setPartChecked(false);
              touch();
            }}
            onKeyDown={(e) => {
              const tail = soScanTail.current;
              if (tail.active) {
                if (e.timeStamp - tail.at < SCAN_KEY_GAP_MS) {
                  // Rest of the shop-order scan: not part of the part number.
                  e.preventDefault();
                  tail.at = e.timeStamp;
                  return;
                }
                tail.active = false;
              }
              // HID scanners end with Enter: jump to quantity instead of submitting.
              if (e.key === "Enter") {
                e.preventDefault();
                setPartNumber(cleanScannedText(partNumber));
                setPartChecked(true);
                if (product) qtyRef.current?.focus();
              }
            }}
            onBlur={() => {
              setPartNumber(cleanScannedText(partNumber));
              setPartChecked(true);
            }}
            list="part-numbers"
            maxLength={60}
            autoComplete="off"
            className="h-14 rounded-control border border-line-strong px-3 font-mono text-lg"
            required
          />
          <datalist id="part-numbers">
            {products.map((p) => (
              <option key={p.partNumber} value={p.partNumber}>
                {p.description}
              </option>
            ))}
          </datalist>
          {product ? (
            <span className="text-sm font-normal text-ink-2">
              {product.description ? `${product.description} · ` : ""}Ruta vigente:{" "}
              {productRouteText(product.route)}
            </span>
          ) : (
            partChecked &&
            typedPart && (
              <span className="text-sm font-semibold text-hold">
                Número de parte no encontrado o sin ruta vigente.
              </span>
            )
          )}
        </label>
        <label className="flex flex-col gap-1 font-semibold">
          Cantidad inicial de piezas
          <input
            ref={qtyRef}
            value={quantity}
            onChange={(e) => {
              setQuantity(e.target.value.replace(/\D/g, ""));
              touch();
            }}
            inputMode="numeric"
            className="h-14 rounded-control border border-line-strong px-3 text-2xl font-semibold"
            required
          />
          <span className="text-sm font-normal text-ink-2">
            La cantidad no se imprime en el ticket: puede cambiar durante el proceso.
          </span>
        </label>
        {error && (
          <p
            role="alert"
            className="rounded-control border border-hold/30 bg-hold-bg p-3 font-semibold text-hold"
          >
            {error}
          </p>
        )}
        {network && (
          <p
            role="alert"
            className="rounded-control border border-warn/30 bg-warn-bg p-3 font-semibold text-warn"
          >
            Sin respuesta del servidor. Presiona CREAR otra vez: es seguro, no se duplicará la
            carga.
          </p>
        )}
        {printError && (
          <p
            role="alert"
            className="rounded-control border border-hold/30 bg-hold-bg p-3 font-semibold text-hold"
          >
            {printError}
          </p>
        )}
        {created && !printError && seq.step !== "sending" && (
          <p
            role="status"
            className="rounded-control border border-ok/30 bg-ok-bg p-3 font-semibold text-ok"
          >
            ✓ Carga {created} creada e impresión registrada.
          </p>
        )}
        <button
          disabled={pending || seq.busy}
          className="h-16 rounded bg-ok text-xl font-semibold text-white disabled:opacity-60"
        >
          {seq.step === "sending"
            ? "REGISTRANDO IMPRESIÓN…"
            : seq.step === "feeding"
              ? "IMPRIMIENDO…"
              : pending
                ? "CREANDO…"
                : printError
                  ? "REINTENTAR IMPRESIÓN"
                  : "CREAR CARGA E IMPRIMIR TICKET"}
        </button>
        {created && (
          <Link
            href={`/tickets/${created}`}
            className="self-start text-sm font-semibold text-wait underline"
          >
            Abrir el ticket de {created} (reimprimir, descargar ZPL)
          </Link>
        )}
      </form>
      <TicketPreview
        shopOrder={cleanScannedText(shopOrder)}
        partNumber={product?.partNumber ?? null}
        sampleCodes={sampleCodes}
        printed={printed}
        phase={printSlotPhase[seq.step]}
        onFed={seq.onFed}
        after={seq.step === "done" && <PrintDoneNotice kind={seq.kind} />}
        {...printer}
      />
    </div>
  );
}
