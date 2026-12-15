"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import {
  createWarehouseBoxesAction,
  editWarehouseBoxAction,
  warehouseHintsAction,
} from "@/app/actions/warehouse";
import type { Suggestion } from "@/domain/warehouse/box";
import {
  AREAS,
  RACKS,
  RACK_POSITIONS,
  isArea,
  misplaced,
  sidesOf,
} from "@/domain/warehouse/places";
import {
  MAX_COPIES,
  SHOP_ORDER,
  validateBox,
  type BoxInput,
  type RouteStepRef,
} from "@/domain/warehouse/validate";
import {
  Banner,
  btnPrimary,
  btnSecondary,
  cx,
  inputClass,
  labelClass,
  segItem,
  segmented,
} from "@/ui/kit";
import { uuidv4 } from "@/ui/uuid";
import { fixScannedText } from "@/domain/ids";

export type BoxFormValues = Omit<BoxInput, "copies">;

export const EMPTY_BOX: BoxFormValues = {
  kind: "",
  partNumber: "",
  wipStep: "",
  rack: "",
  side: "",
  position: "",
  pieces: "",
  addedOn: "",
  shopOrder: "",
  shopOrderDate: "",
};

/**
 * Capture (1–100 identical boxes) or edit of one box. Same rules as the server
 * (src/domain/warehouse/validate.ts), shown while typing; the server re-checks with the real
 * occupancy of the position. Changing rack, side or position is recorded as a relocation.
 */
export function BoxForm({
  mode,
  initial = EMPTY_BOX,
  boxId,
  version,
  today,
  onDone,
}: {
  mode: "create" | "edit";
  initial?: BoxFormValues;
  boxId?: string;
  version?: number;
  today: string;
  onDone?: () => void;
}) {
  const router = useRouter();
  const [v, setV] = useState<BoxFormValues>(initial);
  const [copies, setCopies] = useState("1");
  const [steps, setSteps] = useState<RouteStepRef[]>([]);
  const [suggestions, setSuggestions] = useState<Suggestion[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [touched, setTouched] = useState(false);
  const [pending, start] = useTransition();
  const actionId = useRef<string | null>(null);

  const set = (patch: Partial<BoxFormValues>) => {
    setV((old) => ({ ...old, ...patch }));
    actionId.current = null;
    setSaved(null);
  };

  // Route steps of the part and suggested places, when the kind or the part changes.
  useEffect(() => {
    if (v.kind !== "WIP" && v.kind !== "FG") return;
    const kind = v.kind;
    const t = setTimeout(async () => {
      const res = await warehouseHintsAction(kind, v.partNumber).catch(() => null);
      if (res?.ok) {
        setSteps(res.data.steps);
        setSuggestions(res.data.suggestions);
      }
    }, 300);
    return () => clearTimeout(t);
  }, [v.kind, v.partNumber]);

  const n = mode === "create" ? Math.trunc(Number(copies)) || 0 : 1;
  const check = validateBox({ ...v, copies: n }, { routeSteps: steps, today, occupied: 0 });
  const errors = "errors" in check ? check.errors : [];
  const warn =
    (v.kind === "WIP" || v.kind === "FG") && v.rack && v.side
      ? misplaced({ kind: v.kind, rack: v.rack, side: v.side })
      : null;
  const area = isArea(v.rack);

  function submit(e: React.FormEvent) {
    e.preventDefault();
    setTouched(true);
    if (errors.length) return;
    const clientActionId = (actionId.current ??= uuidv4());
    start(async () => {
      try {
        const res =
          mode === "create"
            ? await createWarehouseBoxesAction({ ...v, copies: n, clientActionId })
            : await editWarehouseBoxAction({ ...v, id: boxId, version, clientActionId });
        if (!res.ok) {
          actionId.current = null;
          return setError(res.error.message);
        }
        setError(null);
        actionId.current = null;
        if (mode === "create") {
          const count = (res.data as { ids: string[] }).ids.length;
          setSaved(`${count} caja${count === 1 ? "" : "s"} guardada${count === 1 ? "" : "s"}.`);
          setCopies("1");
          setTouched(false);
        }
        router.refresh();
        onDone?.();
      } catch {
        setError("Sin respuesta del servidor. Intenta de nuevo (no se duplicará).");
      }
    });
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-3" noValidate>
      <div className="flex flex-wrap items-end gap-3">
        <div className={labelClass}>
          Tipo *
          <div className={segmented} role="radiogroup" aria-label="Tipo">
            {(["WIP", "FG"] as const).map((k) => (
              <button
                key={k}
                type="button"
                role="radio"
                aria-checked={v.kind === k}
                className={cx(segItem(v.kind === k), "h-7 px-4 text-sm")}
                onClick={() => set({ kind: k, wipStep: k === "FG" ? "" : v.wipStep })}
              >
                {k}
              </button>
            ))}
          </div>
        </div>
        <label className={labelClass}>
          Número de parte
          <input
            className={cx(inputClass, "w-44 font-mono")}
            value={v.partNumber}
            onChange={(e) => set({ partNumber: fixScannedText(e.target.value) })}
            maxLength={60}
            placeholder="vacío = no se sabe"
          />
        </label>
        {v.kind === "WIP" && (
          <label className={labelClass}>
            Paso de WIP
            {steps.length ? (
              <select
                className={cx(inputClass, "w-56")}
                value={v.wipStep}
                onChange={(e) => set({ wipStep: e.target.value })}
              >
                <option value="">— no se sabe —</option>
                {steps.map((s) => (
                  <option key={s.sequence} value={String(s.sequence)}>
                    {s.sequence} · {s.processCode}
                  </option>
                ))}
              </select>
            ) : (
              <input
                className={cx(inputClass, "w-40 font-mono")}
                value={v.wipStep}
                onChange={(e) => set({ wipStep: e.target.value })}
                maxLength={40}
                placeholder="sin ruta en ATLAS"
                title="La parte no tiene ruta vigente en ATLAS: se guarda el paso como se escriba."
              />
            )}
          </label>
        )}
        <label className={labelClass}>
          Piezas por caja
          <input
            className={cx(inputClass, "w-28 text-right tabular")}
            inputMode="numeric"
            value={v.pieces}
            onChange={(e) => set({ pieces: e.target.value })}
          />
        </label>
        <label className={labelClass}>
          Fecha añadida
          <input
            type="date"
            className={cx(inputClass, "w-40")}
            max={today}
            value={v.addedOn}
            onChange={(e) => set({ addedOn: e.target.value })}
          />
        </label>
      </div>

      <div className="flex flex-wrap items-end gap-3">
        <label className={labelClass}>
          Rack o área *
          <select
            className={cx(inputClass, "w-40")}
            value={v.rack}
            onChange={(e) => {
              const rack = e.target.value;
              const sides = sidesOf(rack);
              set({
                rack,
                side: sides.length === 1 ? sides[0] : "",
                position: isArea(rack) ? "" : v.position,
              });
            }}
          >
            <option value="">—</option>
            <optgroup label="Racks">
              {RACKS.map((r) => (
                <option key={r.name} value={r.name}>
                  {r.name}
                </option>
              ))}
            </optgroup>
            <optgroup label="Áreas">
              {AREAS.map((a) => (
                <option key={a} value={a}>
                  {a === "AD22" ? "AD22 (sin sub-área)" : a}
                </option>
              ))}
            </optgroup>
          </select>
        </label>
        {!area && (
          <>
            <label className={labelClass}>
              Lado *
              <select
                className={cx(inputClass, "w-20")}
                value={v.side}
                onChange={(e) => set({ side: e.target.value })}
                disabled={!v.rack}
              >
                <option value="">—</option>
                {sidesOf(v.rack).map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </select>
            </label>
            <label className={labelClass}>
              Posición (1–{RACK_POSITIONS})
              <input
                className={cx(inputClass, "w-24 text-right tabular")}
                inputMode="numeric"
                value={v.position}
                onChange={(e) => set({ position: e.target.value })}
              />
            </label>
          </>
        )}
        <label className={labelClass}>
          Shop order
          <span className="flex items-center gap-1 text-sm text-ink-2">
            <span className="font-mono">{SHOP_ORDER.prefix}</span>
            <input
              className={cx(inputClass, "w-20 font-mono")}
              inputMode="numeric"
              maxLength={9}
              value={v.shopOrder.replace(/^424(\d{4})\/1$/, "$1")}
              onChange={(e) => set({ shopOrder: e.target.value })}
              placeholder="____"
            />
            <span className="font-mono">{SHOP_ORDER.suffix}</span>
          </span>
        </label>
        <label className={labelClass}>
          Fecha de la shop order
          <input
            type="date"
            className={cx(inputClass, "w-40")}
            max={today}
            value={v.shopOrderDate}
            onChange={(e) => set({ shopOrderDate: e.target.value })}
          />
        </label>
        {mode === "create" && (
          <label className={labelClass}>
            Cajas iguales (1–{MAX_COPIES})
            <input
              className={cx(inputClass, "w-24 text-right tabular")}
              inputMode="numeric"
              value={copies}
              onChange={(e) => {
                setCopies(e.target.value);
                actionId.current = null;
              }}
            />
          </label>
        )}
      </div>

      {suggestions.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 text-xs text-ink-3">
          <span>
            Sugerencia ({v.kind === "WIP" ? "zona WIP, lados A–E" : "zona FG, lados F–M"}):
          </span>
          {suggestions.map((s) => (
            <button
              key={`${s.side}${s.position}`}
              type="button"
              className={cx(btnSecondary, "h-7 px-2 text-xs")}
              onClick={() => set({ rack: s.rack, side: s.side, position: String(s.position) })}
              title={
                s.samePart
                  ? `${s.samePart} de esta parte, ${s.used} de 6 ocupadas`
                  : "Posición vacía"
              }
            >
              {s.side}
              {s.position} · {s.used}/6{s.samePart ? " · misma parte" : ""}
            </button>
          ))}
        </div>
      )}

      {warn && (
        <Banner tone="warning" compact role="status">
          {warn}. Se puede guardar; quedará marcada como fuera de zona.
        </Banner>
      )}
      {touched && errors.length > 0 && (
        <Banner tone="critical" compact>
          {errors.join(" ")}
        </Banner>
      )}
      {error && (
        <Banner tone="critical" compact>
          {error}
        </Banner>
      )}
      {saved && (
        <Banner tone="success" compact role="status">
          {saved}
        </Banner>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <button type="submit" className={btnPrimary} disabled={pending}>
          {pending
            ? "Guardando…"
            : mode === "create"
              ? `Guardar ${n > 1 ? `${n} cajas` : "caja"}`
              : "Guardar cambios"}
        </button>
        <span className="text-xs text-ink-3">
          * obligatorio. Lo que no se sepa se deja vacío: la caja queda marcada como incompleta.
        </span>
      </div>
    </form>
  );
}
