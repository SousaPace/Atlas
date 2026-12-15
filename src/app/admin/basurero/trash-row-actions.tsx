"use client";

import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";
import { purgeLoadAction, restoreLoadAction } from "@/app/actions/operations";
import { btnDanger, btnDangerSolid, btnSecondary, inputClass } from "@/ui/kit";
import { uuidv4 } from "@/ui/uuid";

/** Restore (no password) or purge now (password) one load of the trash (BR-45). */
export function TrashRowActions({ code, version }: { code: string; version: number }) {
  const router = useRouter();
  const [mode, setMode] = useState<"idle" | "purge">("idle");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  // One id per intended action, kept across network retries (server deduplicates).
  const actionId = useRef<string | null>(null);

  function run(
    fn: (id: string) => Promise<{ ok: boolean; error?: { code: string; message: string } }>,
  ) {
    setError(null);
    const id = (actionId.current ??= uuidv4());
    startTransition(async () => {
      try {
        const res = await fn(id);
        actionId.current = null;
        if (res.ok) {
          setMode("idle");
          setPassword("");
          router.refresh();
        } else if (res.error?.code === "UNAUTHENTICATED") {
          router.push("/login?expired=1");
        } else {
          setError(res.error?.message ?? "No se pudo completar.");
        }
      } catch {
        setError("Sin respuesta del servidor. Reintentar es seguro: no se duplicará.");
      }
    });
  }

  if (mode === "purge") {
    return (
      <form
        className="flex flex-col gap-1.5"
        onSubmit={(e) => {
          e.preventDefault();
          if (!password) return setError("Escribe tu contraseña.");
          run((id) => purgeLoadAction({ clientActionId: id, loadCode: code, password }));
        }}
      >
        <p className="text-xs font-semibold text-hold">
          Se borra por completo con su historial. No se puede deshacer.
        </p>
        <input
          type="password"
          autoFocus
          autoComplete="current-password"
          aria-label={`Tu contraseña para eliminar ${code}`}
          placeholder="Tu contraseña"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          className={inputClass}
        />
        <div className="flex gap-1.5">
          <button
            type="button"
            className={btnSecondary}
            disabled={pending}
            onClick={() => {
              setMode("idle");
              setPassword("");
              setError(null);
              actionId.current = null;
            }}
          >
            Volver
          </button>
          <button className={btnDangerSolid} disabled={pending}>
            {pending ? "Eliminando…" : "Eliminar definitivo"}
          </button>
        </div>
        {error && <p className="text-xs font-semibold text-hold">{error}</p>}
      </form>
    );
  }
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex gap-1.5">
        <button
          className={btnSecondary}
          disabled={pending}
          onClick={() =>
            run((id) =>
              restoreLoadAction({ clientActionId: id, loadCode: code, expectedVersion: version }),
            )
          }
        >
          {pending ? "Reactivando…" : "Reactivar"}
        </button>
        <button
          className={btnDanger}
          disabled={pending}
          onClick={() => {
            actionId.current = uuidv4();
            setError(null);
            setMode("purge");
          }}
        >
          Eliminar ya
        </button>
      </div>
      {error && <p className="text-xs font-semibold text-hold">{error}</p>}
    </div>
  );
}
