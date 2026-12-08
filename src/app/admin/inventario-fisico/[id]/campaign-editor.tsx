"use client";

import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";
import type { getCampaignAdmin } from "@/application/inventory";
import {
  addCampaignLocationAction,
  advanceCampaignAction,
  assignUserAction,
  removeCampaignLocationAction,
  unassignUserAction,
} from "@/app/actions/inventory";
import type { ActionResult } from "@/app/lib/action-result";
import {
  FUNCTION_LABELS,
  INVENTORY_FUNCTIONS,
  type InventoryFunction,
} from "@/domain/inventory/access";
import { ROLE_LABELS, type Role } from "@/domain/states";
import { formatDateTime } from "@/ui/format";
import { Section } from "@/ui/section";
import { uuidv4 } from "@/ui/uuid";
import { useReadOnly } from "@/ui/read-only";

type Campaign = NonNullable<Awaited<ReturnType<typeof getCampaignAdmin>>>;

const NEXT = {
  DRAFT: { to: "COUNTING", label: "ABRIR CONTEO (toma el corte de ATLAS)" },
  COUNTING: { to: "RECONCILING", label: "CERRAR CONTEO E INICIAR CONCILIACIÓN" },
  RECONCILING: { to: "CLOSED", label: "CERRAR CAMPAÑA (resultado histórico)" },
} as const;

export function CampaignEditor({ campaign: c }: { campaign: Campaign }) {
  const router = useRouter();
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [pending, start] = useTransition();
  const advanceId = useRef<string | null>(null);
  const [assign, setAssign] = useState<Record<string, { userId: string; fn: InventoryFunction }>>(
    {},
  );
  const [addLoc, setAddLoc] = useState("");
  const readOnly = useReadOnly(); // ADMIN_READONLY: sees the campaign, changes nothing
  const editable = c.status !== "CLOSED" && !readOnly;

  function run(fn: () => Promise<ActionResult<unknown>>, ok: string) {
    start(async () => {
      try {
        const res = await fn();
        setMsg(res.ok ? { ok: true, text: ok } : { ok: false, text: res.error.message });
        if (res.ok) router.refresh();
      } catch {
        setMsg({ ok: false, text: "Sin respuesta del servidor. Intenta de nuevo." });
      }
    });
  }

  return (
    <div className="flex flex-col gap-3" aria-live="polite">
      {msg && (
        <p
          role={msg.ok ? "status" : "alert"}
          className={`rounded-control border p-2 font-semibold ${msg.ok ? "border-ok/30 bg-ok-bg text-ok" : "border-hold/30 bg-hold-bg text-hold"}`}
        >
          {msg.text}
        </p>
      )}

      {!readOnly && c.status !== "CLOSED" && (
        <div className="flex flex-wrap items-center gap-2">
          {!confirm ? (
            <button
              onClick={() => {
                setConfirm(true);
                advanceId.current = uuidv4();
              }}
              className="h-12 rounded bg-brand px-4 font-semibold text-brand-ink"
            >
              {NEXT[c.status].label}
            </button>
          ) : (
            <>
              <span className="font-semibold">¿Confirmas? Este paso no se puede revertir.</span>
              <button
                onClick={() => setConfirm(false)}
                className="h-12 rounded-control border border-line-strong px-4 font-semibold"
              >
                No
              </button>
              <button
                disabled={pending}
                onClick={() =>
                  run(async () => {
                    const r = await advanceCampaignAction({
                      clientActionId: advanceId.current,
                      campaignId: c.id,
                      to: NEXT[c.status as keyof typeof NEXT].to,
                    });
                    advanceId.current = null;
                    setConfirm(false);
                    return r;
                  }, "Campaña actualizada.")
                }
                className="h-12 rounded bg-ok px-4 font-semibold text-white"
              >
                Sí, continuar
              </button>
            </>
          )}
        </div>
      )}

      {editable && c.status === "DRAFT" && c.availableLocations.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 rounded-control border border-line bg-panel p-2">
          <select
            value={addLoc}
            onChange={(e) => setAddLoc(e.target.value)}
            className="h-10 rounded-control border border-line-strong px-2"
          >
            <option value="">— Agregar localización —</option>
            {c.availableLocations.map((l) => (
              <option key={l.id} value={l.id}>
                {l.code} · {l.name}
              </option>
            ))}
          </select>
          <button
            disabled={!addLoc || pending}
            onClick={() =>
              run(
                () => addCampaignLocationAction({ campaignId: c.id, locationId: addLoc }),
                "Localización agregada.",
              )
            }
            className="h-10 rounded bg-brand px-3 font-semibold text-brand-ink disabled:opacity-40"
          >
            Agregar
          </button>
        </div>
      )}

      <div className="grid gap-3 lg:grid-cols-2">
        {c.locations.map((l) => {
          const a = assign[l.id] ?? { userId: "", fn: "COUNTER" as InventoryFunction };
          const s = c.summary?.byLocation[l.id];
          return (
            <Section
              key={l.id}
              title={`${l.code} · ${l.name}`}
              tone={l.validatedAt ? "neutral" : "wait"}
              actions={
                editable && c.status === "DRAFT" ? (
                  <button
                    onClick={() =>
                      run(
                        () => removeCampaignLocationAction({ campaignLocationId: l.id }),
                        "Localización quitada.",
                      )
                    }
                    className="text-xs text-hold underline"
                  >
                    Quitar
                  </button>
                ) : l.validatedAt ? (
                  <span className="text-xs font-semibold text-ok">
                    ✓ Validada {formatDateTime(l.validatedAt)}
                  </span>
                ) : null
              }
            >
              <div className="p-2 text-sm">
                <div className="text-xs text-ink-2">
                  Alcance: {l.scope.join(", ") || "sin alcance"} · capturas: {l.captures}
                  {s && ` · exactitud ${s.accuracy ?? "—"}% · por conciliar ${s.toReview}`}
                </div>
                <ul className="mt-1">
                  {INVENTORY_FUNCTIONS.map((fn) => {
                    const people = l.assignments.filter((x) => x.function === fn);
                    if (!people.length) return null;
                    return (
                      <li key={fn}>
                        <b>{FUNCTION_LABELS[fn]}:</b>{" "}
                        {people.map((p) => (
                          <span key={p.id} className="mr-2 inline-flex items-center gap-1">
                            {p.name}
                            {editable && (
                              <button
                                aria-label={`Quitar ${p.name}`}
                                onClick={() =>
                                  run(
                                    () => unassignUserAction({ assignmentId: p.id }),
                                    "Asignación quitada.",
                                  )
                                }
                                className="text-hold"
                              >
                                ×
                              </button>
                            )}
                          </span>
                        ))}
                      </li>
                    );
                  })}
                </ul>
                {editable && (
                  <div className="mt-2 flex flex-wrap gap-1">
                    <select
                      value={a.userId}
                      onChange={(e) =>
                        setAssign({ ...assign, [l.id]: { ...a, userId: e.target.value } })
                      }
                      className="h-9 rounded-control border border-line-strong px-1"
                    >
                      <option value="">— Persona —</option>
                      {c.users.map((u) => (
                        <option key={u.id} value={u.id}>
                          {u.displayName} ({ROLE_LABELS[u.role as Role]})
                        </option>
                      ))}
                    </select>
                    <select
                      value={a.fn}
                      onChange={(e) =>
                        setAssign({
                          ...assign,
                          [l.id]: { ...a, fn: e.target.value as InventoryFunction },
                        })
                      }
                      className="h-9 rounded-control border border-line-strong px-1"
                    >
                      {INVENTORY_FUNCTIONS.map((f) => (
                        <option key={f} value={f}>
                          {FUNCTION_LABELS[f]}
                        </option>
                      ))}
                    </select>
                    <button
                      disabled={!a.userId || pending}
                      onClick={() =>
                        run(
                          () =>
                            assignUserAction({
                              campaignLocationId: l.id,
                              userId: a.userId,
                              function: a.fn,
                            }),
                          "Asignación guardada.",
                        )
                      }
                      className="h-9 rounded bg-brand px-2 text-sm font-semibold text-brand-ink disabled:opacity-40"
                    >
                      Asignar
                    </button>
                  </div>
                )}
              </div>
            </Section>
          );
        })}
      </div>
      {c.locations.length === 0 && (
        <p className="text-ink-3">Agrega localizaciones a la campaña.</p>
      )}
    </div>
  );
}
