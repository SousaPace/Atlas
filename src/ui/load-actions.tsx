"use client";

import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";
import type { LoadView } from "@/application/queries/load-view";
import type { LoadCommand, LoadCommandType } from "@/domain/load/commands";
import { formatQty } from "@/ui/format";
import { uuidv4 } from "@/ui/uuid";
import { loadCommandAction } from "@/app/piso/actions";
import Link from "next/link";
import { AREAS, RACKS, isArea, zoneOf } from "@/domain/warehouse/places";
import {
  convertAction,
  enterWarehouseAction,
  relocateLoadAction,
  correctPnAction,
  purgeLoadAction,
  restoreLoadAction,
  reworkAction,
  trashLoadAction,
} from "@/app/actions/operations";
import type { ActionResult } from "@/app/lib/action-result";
import { useReadOnly } from "@/ui/read-only";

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
  /**
   * Not load commands, each its own use case: PURGE_LOAD deletes the load (BR-45),
   * CONVERT splits it into its -M# variants (BR-46).
   */
  type: LoadCommandType | "PURGE_LOAD" | "CONVERT";
  label: string;
  tone: Tone;
  /** What the confirmation panel asks for. */
  fields?: (
    | "quantity"
    | "reason"
    | "comment"
    | "note"
    | "returnTo"
    | "partNumber"
    | "password"
    | "conversion"
    | "placement"
    | "whereIs"
    | "relocateTo"
  )[];
  reasonLabel?: string;
  /** Label of the "note" field (default "Nota de resolución"). */
  noteLabel?: string;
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
  password: string;
  /** BR-46: pieces per variant part number (text as typed). */
  conversion: Record<string, string>;
  /** BR-47: where the load's box goes when it enters the warehouse. */
  placement: Placement;
  /** BR-55: where the load really is (route step position, or "OTHER" + free text). */
  whereIs: string;
  wherePlace: string;
  /** BR-55: admin relocation target (position, or "END" = end of route). */
  relocateTo: string;
};

/** "rack|side" and position (racks only). One load = one ticket = one box. */
type Placement = { place: string; position: string };

/** Places that accept FG (BR-47: only FG enters with a load), racks first. */
const FG_PLACES: { value: string; label: string }[] = [
  ...RACKS.flatMap((r) => r.sides.map((s) => ({ rack: r.name, side: s }))),
  ...AREAS.map((a) => ({ rack: a, side: a })),
]
  .filter((p) => zoneOf(p.rack, p.side)?.accepts.includes("FG"))
  .map((p) => ({
    value: `${p.rack}|${p.side}`,
    label: isArea(p.rack) ? p.rack : `Rack ${p.rack} · lado ${p.side}`,
  }));

const EMPTY: FormValues = {
  quantity: "",
  reason: "",
  reasonId: "",
  comment: "",
  note: "",
  returnTo: "",
  partNumber: "",
  password: "",
  conversion: {},
  placement: { place: "", position: "" },
  whereIs: "",
  wherePlace: "",
  relocateTo: "",
};

type Outcome =
  | { kind: "success"; message: string; links?: { href: string; label: string }[] }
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

  // BR-46: at machining, the box that comes out becomes M1 / M2 / … (the conversion is the
  // CC validation). Listed first: when it applies it is what the operator came to do.
  const variants = view.conversionOptions;
  const convTotal = (v: FormValues) =>
    variants.reduce((a, o) => a + (Number(v.conversion[o.partNumber]) || 0), 0);
  if (variants.length)
    defs.push({
      key: "convert",
      type: "CONVERT",
      label: `CONVERTIR A ${variants.map((o) => o.partNumber.slice(view.partNumber.length + 1)).join(" / ")}`,
      tone: "primary",
      fields: ["conversion"],
      check: (v) => {
        const total = convTotal(v);
        if (total < 1) return "Captura cuántas piezas pasan a cada variante.";
        if (total > q) return `Suman ${formatQty(total)} piezas y la carga tiene ${formatQty(q)}.`;
        return null;
      },
      build: () => ({ type: "CONFIRM_CYCLE" }),
      submit: (v, base) =>
        convertAction({
          ...base,
          outputs: variants
            .map((o) => ({
              partNumber: o.partNumber,
              quantity: Number(v.conversion[o.partNumber]) || 0,
            }))
            .filter((o) => o.quantity > 0),
        }),
      confirmText: (v) => {
        const parts = variants
          .filter((o) => Number(v.conversion[o.partNumber]) > 0)
          .map((o) => `${formatQty(Number(v.conversion[o.partNumber]))} ${o.partNumber}`);
        const rest = q - convTotal(v);
        return `Cada variante sale como carga NUEVA con su ticket: ${parts.join(", ")}. ${
          rest > 0
            ? `Quedan ${formatQty(rest)} piezas de ${view.partNumber} en esta carga (validadas en ${step}).`
            : `No queda nada de ${view.partNumber}: esta carga se cierra (queda ligada a sus variantes).`
        }`;
      },
    });

  // BR-55: before counting, the Cycle Counter confirms where the load is.
  const loc = view.requirement.kind === "CONFIRM_LOCATION" ? view.requirement : null;
  if (has("CONFIRM_LOCATION") && loc)
    defs.push({
      key: "loc-yes",
      type: "CONFIRM_LOCATION",
      label: "SÍ, LA CARGA ESTÁ AQUÍ",
      tone: "primary",
      build: () => ({ type: "CONFIRM_LOCATION" }),
      confirmText: () =>
        `Estás escaneando ${view.displayCode} en ${loc.step}. ¿Confirmas que la carga se encuentra aquí?`,
    });
  if (has("REPORT_MISPLACED") && loc)
    defs.push({
      key: "loc-no",
      type: "REPORT_MISPLACED",
      label: "NO ESTÁ AQUÍ",
      tone: "danger",
      fields: ["whereIs", "note"],
      noteLabel: "Comentario (opcional)",
      check: (v) =>
        !v.whereIs
          ? "Elige dónde se encuentra la carga."
          : v.whereIs === "OTHER" && !v.wherePlace.trim()
            ? "Escribe dónde se encuentra la carga."
            : null,
      build: (v) => ({
        type: "REPORT_MISPLACED",
        reportedPosition: v.whereIs === "OTHER" ? null : Number(v.whereIs),
        reportedPlace: v.whereIs === "OTHER" ? v.wherePlace.trim() : null,
        note: v.note.trim() || null,
      }),
      confirmText: () =>
        `${view.displayCode} no está en ${loc.step}. No se podrá contar hasta que administración la acomode; se avisará a Admin y Superadmin.`,
    });
  if (has("DISMISS_MISPLACED"))
    defs.push({
      key: "loc-dismiss",
      type: "DISMISS_MISPLACED",
      label: "DESCARTAR AVISO DE FUERA DE LUGAR",
      tone: "neutral",
      fields: ["note"],
      noteLabel: "Nota",
      check: (v) => (v.note.trim() ? null : "Escribe una nota."),
      build: (v) => ({ type: "DISMISS_MISPLACED", note: v.note }),
      confirmText: () => "La carga se queda donde está registrada y el Cycle Counter puede volver a confirmarla.",
    });
  if (view.relocateTargets.length)
    defs.push({
      key: "relocate",
      type: "RELOCATE",
      label: "ACOMODAR CARGA",
      tone: "neutral",
      fields: ["relocateTo", "note", "password"],
      noteLabel: "Motivo",
      check: (v) =>
        !v.relocateTo
          ? "Elige dónde queda la carga."
          : !v.note.trim()
            ? "Escribe el motivo."
            : !v.password
              ? "Escribe tu contraseña."
              : null,
      build: () => ({ type: "RELOCATE", targetPosition: null, note: "" }),
      submit: (v, base) =>
        relocateLoadAction({
          ...base,
          targetPosition: v.relocateTo === "END" ? null : Number(v.relocateTo),
          note: v.note,
          password: v.password,
        }),
      confirmText: (v) => {
        const to =
          view.relocateTargets.find((t) => String(t.position ?? "END") === v.relocateTo)?.label ??
          "";
        return `La carga queda en ${to}. Los procesos anteriores que no terminó se rellenan con ${formatQty(q)} piezas a tu nombre.`;
      },
    });

  if (has("CONFIRM_CYCLE"))
    defs.push({
      key: "confirm",
      type: "CONFIRM_CYCLE",
      label: `CONFIRMAR ${formatQty(q)} PIEZAS`,
      tone: "primary",
      build: () => ({ type: "CONFIRM_CYCLE" }),
      confirmText: () => `Confirmas que hay ${formatQty(q)} piezas físicas en ${step}.`,
    });
  if (has("ENTER_WAREHOUSE"))
    defs.push({
      key: "wh",
      type: "ENTER_WAREHOUSE",
      label: "DAR ENTRADA A ALMACÉN",
      tone: "primary",
      fields: ["placement"],
      check: (v) => {
        if (!v.placement.place) return "Elige el rack o área.";
        if (!isArea(v.placement.place.split("|")[0]) && !v.placement.position)
          return "Escribe la posición (1–30).";
        return null;
      },
      build: () => ({ type: "ENTER_WAREHOUSE" }),
      submit: (v, base) => {
        const [rack, side] = v.placement.place.split("|");
        return enterWarehouseAction({
          ...base,
          place: { rack, side, position: isArea(rack) ? "" : v.placement.position },
        });
      },
      confirmText: () =>
        `Entrada a almacén de 1 caja con ${formatQty(q)} piezas, ligada a ${view.displayCode}.`,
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
          "Se libera el HOLD de devolución; la carga queda por entrar a almacén y Almacén confirma su entrada.",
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
          return `Esta carga de devolución (no la original) regresa a ${to} y repite los procesos siguientes; después entrada a almacén.`;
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
  // BR-45: trash (password), restore, purge now (password).
  if (has("TRASH_LOAD"))
    defs.push({
      key: "trash",
      type: "TRASH_LOAD",
      label: "MANDAR AL BASURERO",
      tone: "danger",
      fields: ["reason", "password"],
      reasonLabel: "Motivo (por qué se creó por error)",
      check: (v) => {
        if (!v.reason.trim()) return "Escribe el motivo.";
        return v.password ? null : "Escribe tu contraseña.";
      },
      build: (v) => ({ type: "TRASH_LOAD", reason: v.reason }),
      submit: (v, base) => trashLoadAction({ ...base, reason: v.reason, password: v.password }),
      confirmText: () =>
        `${view.displayCode} desaparece de inventario, piso, búsquedas y estadísticas. Se puede reactivar durante 7 días; después se elimina por completo.`,
    });
  if (has("RESTORE_LOAD")) {
    defs.push({
      key: "restore",
      type: "RESTORE_LOAD",
      label: "REACTIVAR CARGA",
      tone: "primary",
      fields: ["comment"],
      build: (v) => ({ type: "RESTORE_LOAD", comment: v.comment.trim() || null }),
      submit: (v, base) => restoreLoadAction({ ...base, comment: v.comment.trim() || null }),
      confirmText: () =>
        `${view.displayCode} sale del basurero y vuelve a operar donde estaba (${view.currentStep?.label ?? "su proceso"}).`,
    });
    defs.push({
      key: "purge",
      type: "PURGE_LOAD",
      label: "ELIMINAR YA (DEFINITIVO)",
      tone: "danger",
      fields: ["password"],
      check: (v) => (v.password ? null : "Escribe tu contraseña."),
      build: () => ({ type: "RESTORE_LOAD" }),
      submit: (v, base) =>
        purgeLoadAction({
          clientActionId: base.clientActionId,
          loadCode: base.loadCode,
          password: v.password,
        }),
      confirmText: () =>
        `${view.displayCode} se borra por completo con su historial. No se puede deshacer; solo queda una línea en la auditoría.`,
    });
  }
  return defs;
}

const TONE: Record<Tone, string> = {
  // Orion Navy for the main action; solid red only for the consequential ones (HOLD, scrap…)
  primary: "bg-brand text-brand-ink hover:bg-brand-dark",
  danger: "bg-hold text-white hover:bg-hold/90",
  neutral: "border border-line-strong bg-panel text-brand hover:bg-hover",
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
  const readOnly = useReadOnly();
  const router = useRouter();
  const [open, setOpen] = useState<ActionDef | null>(null);
  const [values, setValues] = useState<FormValues>(EMPTY);
  const [formError, setFormError] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [pending, startTransition] = useTransition();
  // One id per intended action. Kept across network retries so the server can deduplicate.
  const actionId = useRef<string | null>(null);

  const defs = actionsFor(view, partNumbers, reasons);
  const convertedTotal = view.conversionOptions.reduce(
    (a, o) => a + (Number(values.conversion[o.partNumber]) || 0),
    0,
  );
  const catalogOf = open?.reasonCatalog?.(values) ?? null;

  function openAction(def: ActionDef) {
    actionId.current = uuidv4();
    setOpen(def);
    // Rework defaults to the whole load; a smaller quantity means a child load (BR-04b).
    setValues({
      ...EMPTY,
      quantity: def.key === "rework" ? String(view.quantity) : "",
    });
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
          if (def.type === "PURGE_LOAD")
            return router.push("/admin/basurero?eliminada=" + view.code);
          setOpen(null);
          const data = res.data as {
            childCode?: string | null;
            children?: { code: string; partNumber: string; quantity: number }[];
          };
          const child = data.childCode;
          setOutcome(
            data.children
              ? {
                  kind: "success",
                  message: "Conversión registrada. Imprime el ticket de cada carga nueva:",
                  links: data.children.map((c) => ({
                    href: `/tickets/${c.code}`,
                    label: `${c.code} · ${c.partNumber} · ${formatQty(c.quantity)} pzs`,
                  })),
                }
              : {
                  kind: "success",
                  message: child
                    ? `Carga hija ${child} creada — registrado. Necesita su ticket (Cycle Counter).`
                    : `${def.label.replace(/\s+/g, " ")} — registrado.`,
                },
          );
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

  if (readOnly) return null; // ADMIN_READONLY: no actions
  return (
    <section className="flex flex-col gap-2" aria-live="polite">
      {outcome?.kind === "success" && (
        <div className="rounded-control border border-ok/30 bg-ok-bg p-3 text-lg font-semibold text-ok">
          <p>✓ {outcome.message}</p>
          {outcome.links && (
            <ul className="mt-2 flex flex-col gap-1.5">
              {outcome.links.map((l) => (
                <li key={l.href}>
                  <Link
                    href={l.href}
                    className="flex min-h-12 items-center rounded-control bg-brand px-3 font-mono text-base text-brand-ink hover:bg-brand-dark"
                  >
                    IMPRIMIR {l.label}
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      {outcome?.kind === "error" && (
        <div
          role="alert"
          className="rounded-control border border-hold/30 bg-hold-bg p-3 text-hold"
        >
          <p className="text-lg font-semibold whitespace-pre-line">{outcome.message}</p>
          {outcome.stale && (
            <button
              onClick={() => {
                setOutcome(null);
                router.refresh();
              }}
              className="mt-2 h-12 w-full rounded-control bg-hold font-semibold text-white"
            >
              ACTUALIZAR INFORMACIÓN
            </button>
          )}
        </div>
      )}
      {outcome?.kind === "network" && (
        <div
          role="alert"
          className="rounded-control border border-warn/30 bg-warn-bg p-3 text-warn"
        >
          <p className="text-lg font-semibold">
            Sin respuesta del servidor. No sabemos si se registró.
          </p>
          <p className="text-sm">Reintentar es seguro: no se duplicará.</p>
          <button
            onClick={send}
            disabled={pending}
            className="mt-2 h-12 w-full rounded-control bg-warn font-semibold text-white"
          >
            {pending ? "Reintentando…" : "REINTENTAR"}
          </button>
        </div>
      )}

      {open ? (
        <div className="flex flex-col gap-3 rounded-card border border-line bg-panel p-3 shadow-card">
          <p className="text-lg font-semibold">{open.label}</p>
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
                className="h-16 rounded-control border border-line-strong px-3 text-3xl font-semibold"
              />
            </label>
          )}
          {open.fields?.includes("whereIs") && (
            <>
              <label className="flex flex-col gap-1 font-semibold">
                ¿Dónde se encuentra la carga?
                <select
                  value={values.whereIs}
                  onChange={(e) => setValues({ ...values, whereIs: e.target.value })}
                  className="h-14 rounded-control border border-line-strong bg-panel px-2 text-lg"
                >
                  <option value="">— Elige —</option>
                  {view.locationOptions.map((t) => (
                    <option key={t.position} value={t.position}>
                      {t.label}
                    </option>
                  ))}
                  <option value="OTHER">Otro lugar (escribirlo)</option>
                </select>
              </label>
              {values.whereIs === "OTHER" && (
                <label className="flex flex-col gap-1 font-semibold">
                  Lugar
                  <input
                    value={values.wherePlace}
                    onChange={(e) => setValues({ ...values, wherePlace: e.target.value })}
                    className="h-14 rounded-control border border-line-strong px-3 text-lg"
                  />
                </label>
              )}
            </>
          )}
          {open.fields?.includes("relocateTo") && (
            <label className="flex flex-col gap-1 font-semibold">
              Dónde queda la carga
              <select
                value={values.relocateTo}
                onChange={(e) => setValues({ ...values, relocateTo: e.target.value })}
                className="h-14 rounded-control border border-line-strong bg-panel px-2 text-lg"
              >
                <option value="">— Elige —</option>
                {view.relocateTargets.map((t) => (
                  <option key={t.position ?? "END"} value={t.position ?? "END"}>
                    {t.label}
                  </option>
                ))}
              </select>
            </label>
          )}
          {open.fields?.includes("returnTo") && (
            <label className="flex flex-col gap-1 font-semibold">
              Proceso al que regresa
              <select
                value={values.returnTo}
                onChange={(e) => setValues({ ...values, returnTo: e.target.value })}
                className="h-14 rounded-control border border-line-strong bg-panel px-2 text-lg"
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
                className="h-14 rounded-control border border-line-strong bg-panel px-2 text-lg"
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
                className="h-14 rounded-control border border-line-strong bg-panel px-2 text-lg"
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
                className="h-14 rounded-control border border-line-strong px-3 text-lg"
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
                className="rounded-control border border-line-strong p-2 text-lg"
              />
            </label>
          )}
          {open.fields?.includes("conversion") && (
            <div className="flex flex-col gap-2">
              {view.conversionOptions.map((o, i) => (
                <label key={o.partNumber} className="flex flex-col gap-1 font-semibold">
                  <span>
                    <span className="font-mono">{o.partNumber}</span>
                    <span className="block text-sm font-normal text-ink-2">Sigue: {o.next}</span>
                  </span>
                  <input
                    autoFocus={i === 0}
                    inputMode="numeric"
                    pattern="[0-9]*"
                    placeholder="0"
                    value={values.conversion[o.partNumber] ?? ""}
                    onChange={(e) =>
                      setValues({
                        ...values,
                        conversion: {
                          ...values.conversion,
                          [o.partNumber]: e.target.value.replace(/\D/g, ""),
                        },
                      })
                    }
                    className="h-14 rounded-control border border-line-strong px-3 text-2xl font-semibold"
                  />
                </label>
              ))}
              <p className="text-sm font-semibold text-ink-2">
                Carga: {formatQty(view.quantity)} pzs · a variantes: {formatQty(convertedTotal)} ·
                quedan de {view.partNumber}: {formatQty(view.quantity - convertedTotal)}
              </p>
            </div>
          )}
          {open.fields?.includes("placement") && (
            <fieldset className="grid grid-cols-2 gap-2 rounded-control border border-line p-2">
              <legend className="px-1 text-sm font-semibold text-ink-2">
                1 caja · {formatQty(view.quantity)} pzs
              </legend>
              <label className="col-span-2 flex flex-col gap-1 font-semibold">
                Rack / área
                <select
                  value={values.placement.place}
                  onChange={(e) =>
                    setValues({ ...values, placement: { place: e.target.value, position: "" } })
                  }
                  className="h-14 rounded-control border border-line-strong bg-panel px-2 text-lg"
                >
                  <option value="">— Elige —</option>
                  {FG_PLACES.map((p) => (
                    <option key={p.value} value={p.value}>
                      {p.label}
                    </option>
                  ))}
                </select>
              </label>
              {values.placement.place && !isArea(values.placement.place.split("|")[0]) && (
                <label className="flex flex-col gap-1 font-semibold">
                  Posición (1–30)
                  <input
                    inputMode="numeric"
                    value={values.placement.position}
                    onChange={(e) =>
                      setValues({
                        ...values,
                        placement: {
                          ...values.placement,
                          position: e.target.value.replace(/\D/g, ""),
                        },
                      })
                    }
                    className="h-14 rounded-control border border-line-strong px-3 text-xl"
                  />
                </label>
              )}
            </fieldset>
          )}
          {open.fields?.includes("password") && (
            <label className="flex flex-col gap-1 font-semibold">
              Tu contraseña
              <input
                type="password"
                autoComplete="current-password"
                autoFocus={!open.fields.includes("reason")}
                value={values.password}
                maxLength={200}
                onChange={(e) => setValues({ ...values, password: e.target.value })}
                className="h-14 rounded-control border border-line-strong px-3 text-lg"
              />
            </label>
          )}
          {open.fields?.includes("note") && (
            <label className="flex flex-col gap-1 font-semibold">
              {open.noteLabel ?? "Nota de resolución"}
              <input
                autoFocus
                value={values.note}
                maxLength={500}
                onChange={(e) => setValues({ ...values, note: e.target.value })}
                className="h-14 rounded-control border border-line-strong px-3 text-lg"
              />
            </label>
          )}
          {(!open.check || !open.check(values)) && (
            <p className="rounded-control bg-surface-2 p-2 font-semibold">
              {open.confirmText(values)}
            </p>
          )}
          {formError && <p className="font-semibold text-hold">{formError}</p>}
          <div className="grid grid-cols-2 gap-2">
            <button
              onClick={() => setOpen(null)}
              disabled={pending}
              className="h-16 rounded-control border border-line-strong bg-panel text-lg font-semibold text-brand hover:bg-hover"
            >
              VOLVER
            </button>
            <button
              onClick={send}
              disabled={pending}
              className={`h-16 rounded-control text-lg font-semibold transition-colors duration-150 disabled:opacity-60 ${TONE[open.tone === "neutral" ? "primary" : open.tone]}`}
            >
              {pending ? "ENVIANDO…" : "CONFIRMAR"}
            </button>
          </div>
        </div>
      ) : (
        <>
          {defs.length === 0 && (
            <p className="rounded-card border border-line bg-panel p-3 shadow-card font-semibold text-ink-2">
              {view.mainBlockedReason ?? "No hay acciones disponibles para tu rol en esta carga."}
            </p>
          )}
          {defs.map((d, i) => (
            <button
              key={d.key}
              onClick={() => openAction(d)}
              className={`rounded-control px-3 py-2 text-left font-semibold break-words transition-colors duration-150 ${i === 0 ? "min-h-20 text-xl lg:min-h-14 lg:text-lg" : "min-h-14 text-base lg:min-h-12"} ${TONE[d.tone]}`}
            >
              {d.label}
            </button>
          ))}
        </>
      )}
    </section>
  );
}
