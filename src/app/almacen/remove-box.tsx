"use client";

import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";
import { removeWarehouseBoxAction } from "@/app/actions/warehouse";
import { Banner, btnDanger, btnDangerSolid, btnSecondary, cx, inputClass, labelClass } from "@/ui/kit";
import { uuidv4 } from "@/ui/uuid";

/** Logical removal with a required reason. The box and its history stay. */
export function RemoveBox({ id, version }: { id: string; version: number }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const actionId = useRef<string | null>(null);

  if (!open)
    return (
      <button type="button" className={btnDanger} onClick={() => setOpen(true)}>
        Dar de baja
      </button>
    );
  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (!reason.trim()) return setError("Escribe el motivo de la baja.");
        const clientActionId = (actionId.current ??= uuidv4());
        start(async () => {
          try {
            const res = await removeWarehouseBoxAction({ id, version, reason, clientActionId });
            if (!res.ok) {
              actionId.current = null;
              return setError(res.error.message);
            }
            router.push("/almacen");
          } catch {
            setError("Sin respuesta del servidor. Intenta de nuevo (no se duplicará).");
          }
        });
      }}
    >
      <label className={labelClass}>
        Motivo de la baja *
        <input
          autoFocus
          className={cx(inputClass, "w-full max-w-md")}
          value={reason}
          maxLength={500}
          onChange={(e) => {
            setReason(e.target.value);
            actionId.current = null;
          }}
          placeholder="Ej. capturada dos veces, ya no está físicamente…"
        />
      </label>
      {error && <Banner tone="critical" compact>{error}</Banner>}
      <div className="flex gap-2">
        <button type="submit" className={btnDangerSolid} disabled={pending}>
          {pending ? "Dando de baja…" : "Confirmar baja"}
        </button>
        <button type="button" className={btnSecondary} onClick={() => setOpen(false)}>
          Cancelar
        </button>
      </div>
      <p className="text-xs text-ink-3">
        La caja deja de contar en el almacén. No se borra: queda en el historial con el motivo.
      </p>
    </form>
  );
}
