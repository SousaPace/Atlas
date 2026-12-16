"use client";

import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";
import { createCampaignAction, upsertLocationAction } from "@/app/actions/inventory";
import { INVENTORY_STATES } from "@/domain/states";
import { Section } from "@/ui/section";
import { uuidv4 } from "@/ui/uuid";
import { useReadOnly } from "@/ui/read-only";

type Loc = {
  id: string;
  code: string;
  name: string;
  processCodes: string[];
  inventoryStates: string[];
  active: boolean;
};
const STATE_LABEL: Record<string, string> = {
  PRODUCTION: "Producción",
  PRE_WAREHOUSE: "Por entrar a almacén",
  WAREHOUSE: "Almacén",
  OUT: "Fuera",
};

export function CampaignForms({ locations }: { locations: Loc[] }) {
  const readOnly = useReadOnly();
  const router = useRouter();
  const [name, setName] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, start] = useTransition();
  const id = useRef<string | null>(null);
  const [loc, setLoc] = useState({
    code: "",
    name: "",
    processCodes: "",
    inventoryStates: [] as string[],
  });

  if (readOnly) return null; // ADMIN_READONLY: no actions
  return (
    <div className="flex flex-col gap-3">
      <Section title="Nueva campaña">
        <form
          className="flex flex-col gap-2 p-2"
          onSubmit={(e) => {
            e.preventDefault();
            const request = { clientActionId: (id.current ??= uuidv4()), name };
            start(async () => {
              const res = await createCampaignAction(request);
              id.current = null;
              if (!res.ok) return setMsg({ ok: false, text: res.error.message });
              router.push(
                `/admin/inventario-fisico/${(res.data as { campaignId: string }).campaignId}`,
              );
            });
          }}
        >
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Inventario Octubre 2026"
            className="h-10 rounded-control border border-line-strong px-2"
          />
          <button
            disabled={pending || name.trim().length < 3}
            className="h-10 rounded bg-brand font-semibold text-brand-ink disabled:opacity-40"
          >
            Crear campaña
          </button>
        </form>
      </Section>
      <Section title="Localizaciones (catálogo)" count={locations.length}>
        <ul className="divide-y divide-line text-sm">
          {locations.map((l) => (
            <li key={l.id} className="flex flex-wrap gap-x-2 px-2 py-1">
              <b className="font-mono">{l.code}</b> {l.name}
              <span className="text-xs text-ink-2">
                {[
                  ...l.processCodes.map((p) => `proc ${p}`),
                  ...l.inventoryStates.map((s) => STATE_LABEL[s]),
                ].join(", ") || "sin alcance"}
              </span>
              <button
                type="button"
                onClick={() =>
                  setLoc({
                    code: l.code,
                    name: l.name,
                    processCodes: l.processCodes.join(","),
                    inventoryStates: l.inventoryStates,
                  })
                }
                className="ml-auto text-xs text-wait underline"
              >
                Editar
              </button>
            </li>
          ))}
        </ul>
        <form
          className="flex flex-col gap-1 border-t border-line p-2"
          onSubmit={(e) => {
            e.preventDefault();
            start(async () => {
              const res = await upsertLocationAction({
                code: loc.code,
                name: loc.name,
                processCodes: loc.processCodes
                  .split(",")
                  .map((x) => x.trim())
                  .filter(Boolean),
                inventoryStates: loc.inventoryStates,
              });
              setMsg(
                res.ok
                  ? { ok: true, text: `Localización ${loc.code} guardada.` }
                  : { ok: false, text: res.error.message },
              );
              if (res.ok) setLoc({ code: "", name: "", processCodes: "", inventoryStates: [] });
              router.refresh();
            });
          }}
        >
          <div className="grid grid-cols-[6rem_1fr] gap-1">
            <input
              placeholder="Código"
              value={loc.code}
              onChange={(e) => setLoc({ ...loc, code: e.target.value.toUpperCase() })}
              className="h-9 rounded-control border border-line-strong px-2"
            />
            <input
              placeholder="Nombre"
              value={loc.name}
              onChange={(e) => setLoc({ ...loc, name: e.target.value })}
              className="h-9 rounded-control border border-line-strong px-2"
            />
          </div>
          <input
            placeholder="Procesos esperados (ej. 100,150)"
            value={loc.processCodes}
            onChange={(e) => setLoc({ ...loc, processCodes: e.target.value })}
            className="h-9 rounded-control border border-line-strong px-2"
          />
          <div className="flex flex-wrap gap-2 text-sm">
            {INVENTORY_STATES.filter((s) => s !== "OUT").map((s) => (
              <label key={s} className="flex items-center gap-1">
                <input
                  type="checkbox"
                  checked={loc.inventoryStates.includes(s)}
                  onChange={(e) =>
                    setLoc({
                      ...loc,
                      inventoryStates: e.target.checked
                        ? [...loc.inventoryStates, s]
                        : loc.inventoryStates.filter((x) => x !== s),
                    })
                  }
                />
                {STATE_LABEL[s]}
              </label>
            ))}
          </div>
          <button
            disabled={pending || !loc.code || !loc.name}
            className="h-9 rounded-control border border-line-strong bg-panel font-semibold text-brand disabled:opacity-40"
          >
            Guardar localización
          </button>
          <p className="text-xs text-ink-3">
            El alcance indica qué material de ATLAS se espera en la localización (para detectar
            cargas contadas en otra sección).
          </p>
        </form>
      </Section>
      {msg && (
        <p
          className={`rounded-control border p-2 text-sm font-semibold ${msg.ok ? "border-ok/30 bg-ok-bg text-ok" : "border-hold/30 bg-hold-bg text-hold"}`}
        >
          {msg.text}
        </p>
      )}
    </div>
  );
}
