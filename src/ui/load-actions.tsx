"use client";

import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";
import type { LoadView } from "@/application/queries/load-view";
import type { LoadCommand, LoadCommandType } from "@/domain/load/commands";
import { formatQty } from "@/ui/format";
import { uuidv4 } from "@/ui/uuid";
import { loadCommandAction } from "@/app/piso/actions";
import { correctPnAction, reworkAction } from "@/app/actions/operations";
import type { ActionResult } from "@/app/lib/action-result";

type Tone = "primary" | "danger" | "neutral";

type Base = { clientActionId: string; loadCode: string; expectedVersion: number };

/** Active catalog reasons (BR-39), by category. */
export type CatalogReason = {
  id: string;
  category: "HOLD" | "REWORK" | "RCV_REJECT" | "LOSS" | "SCRAP";
  label: string;
};
type Catalog = CatalogReason["category"];

/** An action the operator can open, fill in and confirm. */
type ActionDef = {
  key: string;
  type: LoadCommandType;
  label: string;
  tone: Tone;
  /** What the confirmation panel asks for. */
  fields?: ("quantity" | "reason" | "comment" | "note" | "returnTo" | "partNumber")[];
  reasonLabel?: string;
  /**
   * Catalog category of the reason (BR-39). When that category has reasons configured the
   * operator picks one from a list (+ free comment); otherwise free text (transition, BR-42).
   */
  reasonCatalog?: (v: FormValues) => Catalog | null;
  quantityLabel?: string;
  build: (v: FormValues) => LoadCommand;
  /** Use-case actions that are not a single load command (rework split, PN fix). */
  submit?: (v: FormValues, base: Base) => Promise<ActionResult<unknown>>;
  /** Validation shown before sending (server re-validates everything). */
  check?: (v: FormValues) => string | null;
  confirmText: (v: FormValues) => string;
};

type FormValues = {
  quantity: string;
  reason: string;
  reasonId: string;
  comment: string;
  note: string;
  returnTo: string;
  partNumber: string;
};
const EMPTY: FormValues = {
  quantity: "",
  reason: "",
  reasonId: "",
  comment: "",
  note: "",
  returnTo: "",
  partNumber: "",
};

type Outcome =
  | { kind: "success"; message: string }
  | { kind: "error"; message: string; stale: boolean }
  | { kind: "network" };

function actionsFor(view: LoadView, partNumbers: string[], catalog: CatalogReason[]): ActionDef[] {
  const has = (t: LoadCommandType) => view.available.includes(t);
  const configured = (c: Catalog) => catalog.some((r) => r.category === c);
  /** Uses the catalog when configured for that category, else free text. */
  const pick = (c: Catalog) => (configured(c) ? c : null);
  /** Reason given? (catalog id or free text, whichever this action uses) */
  const hasReason = (v: FormValues, c: Catalog | null) =>
    c ? v.reasonId !== "" : v.reason.trim() !== "";
  const reasonFields = (v: FormValues, c: Catalog | null) =>
    c
      ? { reason: "", reasonId: v.reasonId, comment: v.comment.trim() || null }
      : { reason: v.reason, reasonId: null, comment: v.comment.trim() || null };
  const q = view.quantity;
  const step = view.currentStep?.label ?? "";
  const defs: ActionDef[] = [];

  if (has("CONFIRM_CYCLE"))
    defs.push({
      key: "confirm",
      type: "CONFIRM_CYCLE",
      label: `CONFIRMAR ${formatQty(q)} PIEZAS`,
      tone: "primary",
      build: () => ({ type: "CONFIRM_CYCLE" }),
      confirmText: () => `Confirmas que hay ${formatQty(q)} piezas físicas en ${step}.`,
    });
  if (has("SEAL_QUALITY"))
    defs.push({
      key: "quality",
      type: "SEAL_QUALITY",
      label: "DAR SELLO DE CALIDAD",
      tone: "primary",
      build: () => ({ type: "SEAL_QUALITY" }),
      confirmText: () => `Sello de Calidad en ${step} (${formatQty(q)} piezas).`,
    });
  if (has("MOVE"))
    defs.push({
      key: "move",
      type: "MOVE",
      label: `MOVER A ${view.nextStepLabel?.toUpperCase() ?? "SIGUIENTE"}`,
      tone: "primary",
      build: () => ({ type: "MOVE" }),
      confirmText: () => `Mover de ${step} a ${view.nextStepLabel}.`,
    });
  if (has("APPROVE_RCV"))
    defs.push({
      key: "rcv-ok",
      type: "APPROVE_RCV",
      label: "APROBAR RCV",
      tone: "primary",
      fields: ["comment"],
      build: (v) => ({ type: "APPROVE_RCV", comment: v.comment || null }),
      confirmText: () => `Aprobar RCV de ${formatQty(q)} piezas.`,
    });
  if (has("ENTER_WAREHOUSE"))
    defs.push({
      key: "wh",
      type: "ENTER_WAREHOUSE",
      label: "DAR ENTRADA A ALMACÉN",
      tone: "primary",
      build: () => ({ type: "ENTER_WAREHOUSE" }),
      confirmText: () => `Entrada a almacén de ${formatQty(q)} piezas.`,
    });
  if (has("RESOLVE_INCREASE") && view.pendingDiscrepancy) {
    const d = view.pendingDiscrepancy;
    defs.push(
      {
        key: "inc-ok",
        type: "RESOLVE_INCREASE",
        label: `APROBAR AUMENTO ${d.previousQty} → ${d.proposedQty}`,
        tone: "primary",
        fields: ["note"],
        check: (v) => (v.note.trim() ? null : "Escribe una nota de resolución."),
        build: (v) => ({
          type: "RESOLVE_INCREASE",
          discrepancyId: d.id,
          approve: true,
          note: v.note,
        }),
        confirmText: () => `La cantidad cambiará de ${d.previousQty} a ${d.proposedQty}.`,
      },
      {
        key: "inc-no",
        type: "RESOLVE_INCREASE",
        label: "RECHAZAR AUMENTO",
        tone: "danger",
        fields: ["note"],
        check: (v) => (v.note.trim() ? null : "Escribe una nota de resolución."),
        build: (v) => ({
          type: "RESOLVE_INCREASE",
          discrepancyId: d.id,
          approve: false,
          note: v.note,
        }),
        confirmText: () => `Se conserva la cantidad de ${d.previousQty}.`,
      },
    );
  }
  if (has("CHANGE_QUANTITY"))
    defs.push({
      key: "qty",
      type: "CHANGE_QUANTITY",
      label: "CAMBIAR CANTIDAD",
      tone: "neutral",
      fields: ["quantity", "reason", "comment"],
      reasonLabel: "Motivo (obligatorio si aumenta o queda en 0)",
      // Only a decrease is a count loss (catalog); an increase request keeps free text.
      reasonCatalog: (v) => (v.quantity !== "" && Number(v.quantity) < q ? pick("LOSS") : null),
      check: (v) => {
        const n = Number(v.quantity);
        if (v.quantity === "" || !Number.isInteger(n) || n < 0)
          return "Captura la cantidad física (0 o más).";
        if (n === q) return "Es la misma cantidad del sistema: usa CONFIRMAR.";
        const c = n < q ? pick("LOSS") : null;
        if ((n > q || n === 0) && !hasReason(v, c)) return "Indica el motivo.";
        return null;
      },
      build: (v) => {
        const n = Number(v.quantity);
        const c = n < q ? pick("LOSS") : null;
        const r = reasonFields(v, c);
        return {
          type: "CHANGE_QUANTITY",
          newQuantity: n,
          reason: r.reason || null,
          reasonId: r.reasonId,
          comment: r.comment,
        };
      },
      confirmText: (v) => {
        const n = Number(v.quantity);
        if (n === 0)
          return `La carga quedará VACÍA (0). Pérdida de ${formatQty(q)} piezas. Ya no podrá continuar.`;
        if (n > q)
          return `Aumento ${formatQty(q)} → ${formatQty(n)} (+${formatQty(n - q)}). NO se aplica todavía: la carga quedará BLOQUEADA hasta que Admin apruebe.`;
        return `${formatQty(q)} → ${formatQty(n)}: pérdida de ${formatQty(q - n)} piezas en ${step}. Después debes CONFIRMAR.`;
      },
    });
  if (has("REJECT_RCV"))
    defs.push({
      key: "rcv-no",
      type: "REJECT_RCV",
      label: "RECHAZAR EN RCV",
      tone: "danger",
      fields: ["reason", "comment"],
      reasonLabel: "Motivo del rechazo",
      reasonCatalog: () => pick("RCV_REJECT"),
      check: (v) => (hasReason(v, pick("RCV_REJECT")) ? null : "Indica el motivo del rechazo."),
      build: (v) => ({ type: "REJECT_RCV", ...reasonFields(v, pick("RCV_REJECT")) }),
      confirmText: () => "La carga quedará en HOLD y no podrá entrar a almacén.",
    });
  if (has("PLACE_HOLD"))
    defs.push({
      key: "hold",
      type: "PLACE_HOLD",
      label: "PONER EN HOLD",
      tone: "danger",
      fields: ["reason", "comment"],
      reasonLabel: "Motivo del HOLD",
      reasonCatalog: () => pick("HOLD"),
      check: (v) => (hasReason(v, pick("HOLD")) ? null : "Indica el motivo del HOLD."),
      build: (v) => ({ type: "PLACE_HOLD", ...reasonFields(v, pick("HOLD")) }),
      confirmText: () => "La carga quedará bloqueada de inmediato.",
    });
  if (has("RELEASE_HOLD"))
    for (const h of view.openHolds)
      defs.push({
        key: `release-${h.id}`,
        type: "RELEASE_HOLD",
        label: `LIBERAR HOLD: ${h.reason}`,
        tone: "neutral",
        fields: ["comment"],
        check: (v) => (v.comment.trim() ? null : "Escribe el comentario de liberación."),
        build: (v) => ({ type: "RELEASE_HOLD", holdId: h.id, comment: v.comment }),
        confirmText: () => `Liberar el HOLD “${h.reason}”.`,
      });
  if (has("CANCEL_VALIDATION"))
    defs.push({
      key: "cancel",
      type: "CANCEL_VALIDATION",
      label: "NO PUEDO VALIDAR (CANCELAR)",
      tone: "neutral",
      fields: ["reason"],
      reasonLabel: "Motivo",
      check: (v) => (v.reason.trim() ? null : "Escribe el motivo."),
      build: (v) => ({ type: "CANCEL_VALIDATION", reason: v.reason }),
      confirmText: () => "No se modifica la carga; solo se registra el motivo.",
    });
  if (has("DISPOSITION_RETURN")) {
    defs.push(
      {
        key: "ret-restock",
        type: "DISPOSITION_RETURN",
        label: "DEVOLUCIÓN: REGRESAR A INVENTARIO",
        tone: "primary",
        fields: ["note"],
        check: (v) => (v.note.trim() ? null : "Escribe la nota de disposición."),
        build: (v) => ({ type: "DISPOSITION_RETURN", resolution: "RESTOCK", note: v.note }),
        confirmText: () =>
          "Se libera el HOLD de devolución; la carga pasa por RCV antes de entrar a almacén.",
      },
      {
        key: "ret-rework",
        type: "DISPOSITION_RETURN",
        label: "DEVOLUCIÓN: MANDAR A RETRABAJO",
        tone: "neutral",
        fields: ["returnTo", "note"],
        check: (v) =>
          !v.returnTo
            ? "Elige el proceso al que regresa."
            : v.note.trim()
              ? null
              : "Escribe la nota de disposición.",
        build: (v) => ({
          type: "DISPOSITION_RETURN",
          resolution: "REWORK",
          note: v.note,
          returnToPosition: Number(v.returnTo),
        }),
        confirmText: (v) => {
          const to = view.reworkTargets.find((t) => String(t.position) === v.returnTo)?.label ?? "";
          return `Esta carga de devolución (no la original) regresa a ${to} y repite los procesos siguientes; después pre-almacén → RCV → almacén.`;
        },
      },
      {
        key: "ret-scrap",
        type: "DISPOSITION_RETURN",
        label: "DEVOLUCIÓN: MANDAR A SCRAP",
        tone: "danger",
        fields: ["note"],
        check: (v) => (v.note.trim() ? null : "Escribe la nota de disposición."),
        build: (v) => ({ type: "DISPOSITION_RETURN", resolution: "SCRAP", note: v.note }),
        confirmText: () =>
          `Las ${formatQty(q)} piezas devueltas se registran como SCRAP. La carga queda vacía.`,
      },
    );
  }
  if (has("START_REWORK"))
    defs.push({
      key: "rework",
      type: "START_REWORK",
      label: "MANDAR A RETRABAJO",
      tone: "neutral",
      fields: ["quantity", "returnTo", "reason", "comment"],
      quantityLabel: `Cantidad a retrabajar (máx. ${q})`,
      reasonLabel: "Motivo del retrabajo",
      reasonCatalog: () => pick("REWORK"),
      check: (v) => {
        const n = Number(v.quantity);
        if (!Number.isInteger(n) || n < 1 || n > q) return `Captura una cantidad entre 1 y ${q}.`;
        if (!v.returnTo) return "Elige el proceso al que regresa.";
        if (!hasReason(v, pick("REWORK"))) return "Indica el motivo.";
        return null;
      },
      build: () => ({ type: "START_REWORK", quantity: 0, reason: "", returnToPosition: 0 }),
      submit: (v, base) =>
        reworkAction({
          ...base,
          quantity: Number(v.quantity),
          ...reasonFields(v, pick("REWORK")),
          returnToPosition: Number(v.returnTo),
        }),
      confirmText: (v) => {
        const n = Number(v.quantity);
        const to = view.reworkTargets.find((t) => String(t.position) === v.returnTo)?.label ?? "";
        return n === q
          ? `Toda la carga regresa a ${to} y repite los procesos siguientes.`
          : `Se separan ${formatQty(n)} piezas en una CARGA HIJA nueva (${view.code}-R…) con ticket propio, que regresa a ${to}. Esta carga queda con ${formatQty(q - n)}.`;
      },
    });
  if (has("RECORD_SCRAP"))
    defs.push({
      key: "scrap",
      type: "RECORD_SCRAP",
      label: "REGISTRAR SCRAP",
      tone: "danger",
      fields: ["quantity", "reason", "comment"],
      quantityLabel: `Piezas a scrap (máx. ${q})`,
      reasonLabel: "Motivo del scrap",
      reasonCatalog: () => pick("SCRAP"),
      check: (v) => {
        const n = Number(v.quantity);
        if (!Number.isInteger(n) || n < 1 || n > q) return `Captura una cantidad entre 1 y ${q}.`;
        return hasReason(v, pick("SCRAP")) ? null : "Indica el motivo.";
      },
      build: (v) => ({
        type: "RECORD_SCRAP",
        quantity: Number(v.quantity),
        ...reasonFields(v, pick("SCRAP")),
      }),
      confirmText: (v) =>
        Number(v.quantity) === q
          ? `Toda la carga (${formatQty(q)}) va a SCRAP y queda vacía.`
          : `${formatQty(Number(v.quantity))} piezas a SCRAP; quedan ${formatQty(q - Number(v.quantity))}.`,
    });
  if (has("RESOLVE_HOLD_TO_SCRAP"))
    for (const h of view.openHolds)
      defs.push({
        key: `hold-scrap-${h.id}`,
        type: "RESOLVE_HOLD_TO_SCRAP",
        label: `RESOLVER HOLD A SCRAP: ${h.reason}`,
        tone: "danger",
        fields: ["quantity", "reason", "comment"],
        quantityLabel: `Piezas a scrap (máx. ${q}); el resto se libera`,
        reasonLabel: "Motivo del scrap",
        reasonCatalog: () => pick("SCRAP"),
        check: (v) => {
          const n = Number(v.quantity);
          if (!Number.isInteger(n) || n < 1 || n > q) return `Captura una cantidad entre 1 y ${q}.`;
          return hasReason(v, pick("SCRAP")) ? null : "Indica el motivo.";
        },
        build: (v) => ({
          type: "RESOLVE_HOLD_TO_SCRAP",
          holdId: h.id,
          quantity: Number(v.quantity),
          ...reasonFields(v, pick("SCRAP")),
        }),
        confirmText: (v) =>
          `Se libera el HOLD “${h.reason}” mandando ${formatQty(Number(v.quantity))} piezas a SCRAP (queda auditado).`,
      });
  if (has("CORRECT_PART_NUMBER") && partNumbers.length)
    defs.push({
      key: "pn",
      type: "CORRECT_PART_NUMBER",
      label: "CORREGIR NÚMERO DE PARTE",
      tone: "neutral",
      fields: ["partNumber", "reason"],
      reasonLabel: "Motivo de la corrección",
      check: (v) => {
        if (!v.partNumber) return "Elige el número de parte correcto.";
        if (v.partNumber === view.partNumber) return "Es el mismo número de parte.";
        return v.reason.trim() ? null : "Escribe el motivo.";
      },
      build: () => ({
        type: "CORRECT_PART_NUMBER",
        toProductId: "",
        toPartNumber: "",
        toProductActive: true,
        reason: "",
      }),
      submit: (v, base) => correctPnAction({ ...base, partNumber: v.partNumber, reason: v.reason }),
      confirmText: (v) =>
        `${view.partNumber} → ${v.partNumber}. La ruta congelada NO cambia; queda registrado el PN anterior.`,
    });
  return defs;
}

const TONE: Record<Tone, string> = {
  primary: "bg-ok text-white",
  danger: "bg-hold text-white",
  neutral: "bg-white text-ink border-2 border-ink",
};

export function LoadActions({
  view,
  partNumbers = [],
  reasons = [],
}: {
  view: LoadView;
  partNumbers?: string[];
  reasons?: CatalogReason[];
}) {
  const router = useRouter();
  const [open, setOpen] = useState<ActionDef | null>(null);
  const [values, setValues] = useState<FormValues>(EMPTY);
  const [formError, setFormError] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [pending, startTransition] = useTransition();
  // One id per intended action. Kept across network retries so the server can deduplicate.
  const actionId = useRef<string | null>(null);

  const defs = actionsFor(view, partNumbers, reasons);
  const catalogOf = open?.reasonCatalog?.(values) ?? null;

  function openAction(def: ActionDef) {
    actionId.current = uuidv4();
    setOpen(def);
    // Rework defaults to the whole load; a smaller quantity means a child load (BR-04b).
    setValues({ ...EMPTY, quantity: def.key === "rework" ? String(view.quantity) : "" });
    setFormError(null);
    setOutcome(null);
  }

  function send() {
    if (!open || pending) return;
    const err = open.check?.(values) ?? null;
    if (err) return setFormError(err);
    setFormError(null);
    const def = open;
    const base: Base = {
      clientActionId: (actionId.current ??= uuidv4()),
      loadCode: view.code,
      expectedVersion: view.version,
    };
    startTransition(async () => {
      try {
        const res = def.submit
          ? await def.submit(values, base)
          : await loadCommandAction({ ...base, command: def.build(values) });
        if (res.ok) {
          actionId.current = null;
          setOpen(null);
          const child = (res.data as { childCode?: string | null }).childCode;
          setOutcome({
            kind: "success",
            message: child
              ? `Carga hija ${child} creada — registrado. Necesita su ticket (Cycle Counter).`
              : `${def.label.replace(/\s+/g, " ")} — registrado.`,
          });
          router.refresh();
        } else if (res.error.code === "UNAUTHENTICATED") {
          router.push("/login?expired=1");
        } else {
          actionId.current = null; // a rejected action is final; a new attempt is a new action
          setOutcome({
            kind: "error",
            message: res.error.message,
            stale: res.error.code === "STALE_STATE",
          });
        }
      } catch {
        // Network failure: we don't know if it reached the server. Retrying with the SAME id is safe.
        setOutcome({ kind: "network" });
      }
    });
  }

  return (
    <section className="flex flex-col gap-2" aria-live="polite">
      {outcome?.kind === "success" && (
        <p className="rounded border-2 border-ok bg-ok-bg p-3 text-lg font-bold text-ok">
          ✓ {outcome.message}
        </p>
      )}
      {outcome?.kind === "error" && (
        <div role="alert" className="rounded border-2 border-hold bg-hold-bg p-3 text-hold">
          <p className="text-lg font-bold whitespace-pre-line">{outcome.message}</p>
          {outcome.stale && (
            <button
              onClick={() => {
                setOutcome(null);
                router.refresh();
              }}
              className="mt-2 h-12 w-full rounded bg-hold font-bold text-white"
            >
              ACTUALIZAR INFORMACIÓN
            </button>
          )}
        </div>
      )}
      {outcome?.kind === "network" && (
        <div role="alert" className="rounded border-2 border-warn bg-warn-bg p-3 text-warn">
          <p className="text-lg font-bold">
            Sin respuesta del servidor. No sabemos si se registró.
          </p>
          <p className="text-sm">Reintentar es seguro: no se duplicará.</p>
          <button
            onClick={send}
            disabled={pending}
            className="mt-2 h-12 w-full rounded bg-warn font-bold text-white"
          >
            {pending ? "Reintentando…" : "REINTENTAR"}
          </button>
        </div>
      )}

      {open ? (
        <div className="flex flex-col gap-3 rounded border-2 border-ink bg-panel p-3">
          <p className="text-lg font-black">{open.label}</p>
          {open.fields?.includes("quantity") && (
            <label className="flex flex-col gap-1 font-semibold">
              {open.quantityLabel ?? "Cantidad física contada"}
              <input
                autoFocus
                inputMode="numeric"
                pattern="[0-9]*"
                value={values.quantity}
                onChange={(e) =>
                  setValues({ ...values, quantity: e.target.value.replace(/\D/g, "") })
                }
                className="h-16 rounded border-2 border-ink px-3 text-3xl font-black"
              />
            </label>
          )}
          {open.fields?.includes("returnTo") && (
            <label className="flex flex-col gap-1 font-semibold">
              Proceso al que regresa
              <select
                value={values.returnTo}
                onChange={(e) => setValues({ ...values, returnTo: e.target.value })}
                className="h-14 rounded border-2 border-ink bg-white px-2 text-lg"
              >
                <option value="">— Elige —</option>
                {view.reworkTargets.map((t) => (
                  <option key={t.position} value={t.position}>
                    {t.label}
                  </option>
                ))}
              </select>
            </label>
          )}
          {open.fields?.includes("partNumber") && (
            <label className="flex flex-col gap-1 font-semibold">
              Número de parte correcto
              <select
                value={values.partNumber}
                onChange={(e) => setValues({ ...values, partNumber: e.target.value })}
                className="h-14 rounded border-2 border-ink bg-white px-2 text-lg"
              >
                <option value="">— Elige —</option>
                {partNumbers.map((pn) => (
                  <option key={pn}>{pn}</option>
                ))}
              </select>
            </label>
          )}
          {open.fields?.includes("reason") && catalogOf && (
            <label className="flex flex-col gap-1 font-semibold">
              {open.reasonLabel ?? "Motivo"}
              <select
                value={values.reasonId}
                onChange={(e) => setValues({ ...values, reasonId: e.target.value })}
                className="h-14 rounded border-2 border-ink bg-white px-2 text-lg"
              >
                <option value="">— Elige el motivo —</option>
                {reasons
                  .filter((r) => r.category === catalogOf)
                  .map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.label}
                    </option>
                  ))}
              </select>
            </label>
          )}
          {open.fields?.includes("reason") && !catalogOf && (
            <label className="flex flex-col gap-1 font-semibold">
              {open.reasonLabel ?? "Motivo"}
              <input
                autoFocus={!open.fields.includes("quantity")}
                value={values.reason}
                maxLength={200}
                onChange={(e) => setValues({ ...values, reason: e.target.value })}
                className="h-14 rounded border-2 border-ink px-3 text-lg"
              />
            </label>
          )}
          {open.fields?.includes("comment") && (
            <label className="flex flex-col gap-1 font-semibold">
              {open.type === "RELEASE_HOLD" ? "Comentario" : "Comentario (opcional)"}
              <textarea
                value={values.comment}
                maxLength={1000}
                rows={2}
                onChange={(e) => setValues({ ...values, comment: e.target.value })}
                className="rounded border-2 border-ink p-2 text-lg"
              />
            </label>
          )}
          {open.fields?.includes("note") && (
            <label className="flex flex-col gap-1 font-semibold">
              Nota de resolución
              <input
                autoFocus
                value={values.note}
                maxLength={500}
                onChange={(e) => setValues({ ...values, note: e.target.value })}
                className="h-14 rounded border-2 border-ink px-3 text-lg"
              />
            </label>
          )}
          {(!open.check || !open.check(values)) && (
            <p className="rounded bg-canvas p-2 font-semibold">{open.confirmText(values)}</p>
          )}
          {formError && <p className="font-bold text-hold">{formError}</p>}
          <div className="grid grid-cols-2 gap-2">
            <button
              onClick={() => setOpen(null)}
              disabled={pending}
              className="h-16 rounded border-2 border-ink text-lg font-bold"
            >
              VOLVER
            </button>
            <button
              onClick={send}
              disabled={pending}
              className={`h-16 rounded text-lg font-black disabled:opacity-60 ${TONE[open.tone === "neutral" ? "primary" : open.tone]}`}
            >
              {pending ? "ENVIANDO…" : "CONFIRMAR"}
            </button>
          </div>
        </div>
      ) : (
        <>
          {defs.length === 0 && (
            <p className="rounded border-2 border-line bg-panel p-3 font-semibold text-ink-2">
              {view.mainBlockedReason ?? "No hay acciones disponibles para tu rol en esta carga."}
            </p>
          )}
          {defs.map((d, i) => (
            <button
              key={d.key}
              onClick={() => openAction(d)}
              className={`rounded px-3 py-2 text-left font-black break-words ${i === 0 ? "min-h-20 text-xl" : "min-h-14 text-base"} ${TONE[d.tone]}`}
            >
              {d.label}
            </button>
          ))}
        </>
      )}
    </section>
  );
}
