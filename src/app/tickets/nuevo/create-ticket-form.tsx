"use client";

import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";
import { uuidv4 } from "@/ui/uuid";
import { createLoadAction } from "../actions";

type Product = { partNumber: string; description: string; route: string[] };

export function CreateTicketForm({ products }: { products: Product[] }) {
  const router = useRouter();
  const [partNumber, setPartNumber] = useState("");
  const [shopOrder, setShopOrder] = useState("");
  const [quantity, setQuantity] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [network, setNetwork] = useState(false);
  const [pending, start] = useTransition();
  const actionId = useRef<string | null>(null);
  const qtyRef = useRef<HTMLInputElement>(null);

  const product = products.find((p) => p.partNumber === partNumber);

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
    if (!partNumber || !shopOrder.trim() || !Number.isInteger(qty) || qty < 1) {
      setError("Completa número de parte, Shop Order y una cantidad mayor a cero.");
      return;
    }
    const request = {
      clientActionId: (actionId.current ??= uuidv4()),
      partNumber,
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
      className="flex flex-col gap-4 rounded border-2 border-ink bg-panel p-4"
    >
      <label className="flex flex-col gap-1 font-semibold">
        Número de parte
        <select
          value={partNumber}
          onChange={(e) => {
            setPartNumber(e.target.value);
            touch();
          }}
          className="h-14 rounded border-2 border-ink bg-white px-2 text-lg"
          required
        >
          <option value="">— Selecciona —</option>
          {products.map((p) => (
            <option key={p.partNumber} value={p.partNumber}>
              {p.partNumber} · {p.description}
            </option>
          ))}
        </select>
        {product && (
          <span className="text-sm font-normal text-ink-2">
            Ruta vigente: {product.route.join(" → ")} → Almacén
          </span>
        )}
      </label>
      <label className="flex flex-col gap-1 font-semibold">
        Shop Order (escanear o escribir)
        <input
          value={shopOrder}
          onChange={(e) => {
            setShopOrder(e.target.value.replace(/[\^~]/g, ""));
            touch();
          }}
          onKeyDown={(e) => {
            // HID scanners end with Enter: jump to quantity instead of submitting.
            if (e.key === "Enter") {
              e.preventDefault();
              qtyRef.current?.focus();
            }
          }}
          maxLength={60}
          autoComplete="off"
          className="h-14 rounded border-2 border-ink px-3 font-mono text-lg"
          required
        />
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
          className="h-14 rounded border-2 border-ink px-3 text-2xl font-bold"
          required
        />
        <span className="text-sm font-normal text-ink-2">
          La cantidad no se imprime en el ticket: puede cambiar durante el proceso.
        </span>
      </label>
      {error && (
        <p
          role="alert"
          className="rounded border-2 border-hold bg-hold-bg p-3 font-semibold text-hold"
        >
          {error}
        </p>
      )}
      {network && (
        <p
          role="alert"
          className="rounded border-2 border-warn bg-warn-bg p-3 font-semibold text-warn"
        >
          Sin respuesta del servidor. Presiona CREAR otra vez: es seguro, no se duplicará la carga.
        </p>
      )}
      <button
        disabled={pending}
        className="h-16 rounded bg-ok text-xl font-black text-white disabled:opacity-60"
      >
        {pending ? "CREANDO…" : "CREAR CARGA Y TICKET"}
      </button>
    </form>
  );
}
