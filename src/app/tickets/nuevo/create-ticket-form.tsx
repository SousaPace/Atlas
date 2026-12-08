"use client";

import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";
import { uuidv4 } from "@/ui/uuid";
import { createLoadAction } from "../actions";

type Product = { partNumber: string; description: string; route: string[] };

export function CreateTicketForm({ products }: { products: Product[] }) {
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

  // Typed or scanned: match the catalog ignoring case so a scanner in lowercase still resolves.
  const typedPart = partNumber.trim().toUpperCase();
  const product = products.find((p) => p.partNumber.toUpperCase() === typedPart);

  // Any edit makes it a different request → new id.
  const touch = () => {
    actionId.current = null;
    setError(null);
    setNetwork(false);
  };

  function submit(e?: React.FormEvent) {
    e?.preventDefault();
    if (pending) return;
    const qty = Number(quantity);
    if (!shopOrder.trim() || !partNumber.trim() || !Number.isInteger(qty) || qty < 1) {
      setError("Completa Shop Order, número de parte y una cantidad mayor a cero.");
      return;
    }
    if (!product) {
      setError(`El número de parte ${partNumber.trim()} no existe o no tiene ruta vigente.`);
      partRef.current?.focus();
      return;
    }
    const request = {
      clientActionId: (actionId.current ??= uuidv4()),
      partNumber: product.partNumber,
      shopOrderNumber: shopOrder.trim(),
      quantity: qty,
    };
    start(async () => {
      try {
        const res = await createLoadAction(request);
        if (res.ok) {
          router.push(`/tickets/${res.data.code}?nueva=1`);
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
    <form
      onSubmit={submit}
      className="flex flex-col gap-4 rounded-card border border-line bg-panel p-4 shadow-card"
    >
      <label className="flex flex-col gap-1 font-semibold">
        Shop Order (escanear o escribir)
        <input
          value={shopOrder}
          onChange={(e) => {
            setShopOrder(e.target.value.replace(/[\^~]/g, ""));
            touch();
          }}
          onKeyDown={(e) => {
            // HID scanners end with Enter: jump to part number instead of submitting.
            if (e.key === "Enter") {
              e.preventDefault();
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
            setPartNumber(e.target.value.replace(/[\^~]/g, ""));
            setPartChecked(false);
            touch();
          }}
          onKeyDown={(e) => {
            // HID scanners end with Enter: jump to quantity instead of submitting.
            if (e.key === "Enter") {
              e.preventDefault();
              setPartChecked(true);
              if (product) qtyRef.current?.focus();
            }
          }}
          onBlur={() => setPartChecked(true)}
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
            {product.route.join(" → ")} → Pre-almacén → Almacén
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
          Sin respuesta del servidor. Presiona CREAR otra vez: es seguro, no se duplicará la carga.
        </p>
      )}
      <button
        disabled={pending}
        className="h-16 rounded bg-ok text-xl font-semibold text-white disabled:opacity-60"
      >
        {pending ? "CREANDO…" : "CREAR CARGA Y TICKET"}
      </button>
    </form>
  );
}
