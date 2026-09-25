"use client";

import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";
import { createShipmentAction } from "@/app/actions/operations";
import { uuidv4 } from "@/ui/uuid";

export function NewShipment() {
  const router = useRouter();
  const [customer, setCustomer] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const id = useRef<string | null>(null);
  return (
    <form
      className="flex flex-wrap items-end gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        const request = { clientActionId: (id.current ??= uuidv4()), customer };
        start(async () => {
          try {
            const res = await createShipmentAction(request);
            if (!res.ok) {
              id.current = null;
              return setError(res.error.message);
            }
            router.push(`/embarques/${(res.data as { shipmentId: string }).shipmentId}`);
          } catch {
            setError("Sin respuesta del servidor. Intenta de nuevo (no se duplicará).");
          }
        });
      }}
    >
      <label className="flex flex-col text-xs font-bold uppercase text-ink-2">
        Cliente
        <input
          value={customer}
          onChange={(e) => {
            setCustomer(e.target.value);
            id.current = null;
          }}
          maxLength={120}
          className="h-12 rounded border-2 border-ink px-2 text-base"
        />
      </label>
      <button
        disabled={pending}
        className="h-12 rounded bg-brand px-4 font-bold text-brand-ink disabled:opacity-60"
      >
        {pending ? "Creando…" : "+ Nuevo embarque"}
      </button>
      {error && <p className="w-full font-bold text-hold">{error}</p>}
    </form>
  );
}
