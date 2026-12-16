"use client";

import type { LucideIcon } from "lucide-react";
import {
  ArchiveRestore,
  Ban,
  BellOff,
  Check,
  ChevronDown,
  ClipboardCheck,
  Ellipsis,
  Hash,
  LoaderCircle,
  LockOpen,
  MapPinCheck,
  MapPinX,
  Move,
  OctagonMinus,
  PackageCheck,
  PenLine,
  Printer,
  RefreshCw,
  RotateCcw,
  Split,
  Trash2,
  TriangleAlert,
  Warehouse,
  X,
} from "lucide-react";
import { useRouter } from "next/navigation";
import { createElement, useEffect, useRef, useState, useTransition, type ReactNode } from "react";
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
import {
  Banner,
  EmptyState,
  btnDangerSolid,
  btnPrimary,
  btnSecondary,
  cx,
  inputClass,
} from "@/ui/kit";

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
  /** Sentence-case label of the admin sheet (the floor keeps its operating vocabulary). */
  adminLabel: string;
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
      adminLabel: `Convertir a ${variants.map((o) => o.partNumber.slice(view.partNumber.length + 1)).join(" / ")}`,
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
      adminLabel: "La carga está aquí",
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
      adminLabel: "La carga no está aquí",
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
      adminLabel: "Descartar aviso de fuera de lugar",
      tone: "neutral",
      fields: ["note"],
      noteLabel: "Nota",
      check: (v) => (v.note.trim() ? null : "Escribe una nota."),
      build: (v) => ({ type: "DISMISS_MISPLACED", note: v.note }),
      confirmText: () =>
        "La carga se queda donde está registrada y el Cycle Counter puede volver a confirmarla.",
    });
  if (view.relocateTargets.length)
    defs.push({
      key: "relocate",
      type: "RELOCATE",
      label: "ACOMODAR CARGA",
      adminLabel: "Acomodar carga",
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
      adminLabel: `Confirmar ${formatQty(q)} piezas`,
      tone: "primary",
      build: () => ({ type: "CONFIRM_CYCLE" }),
      confirmText: () => `Confirmas que hay ${formatQty(q)} piezas físicas en ${step}.`,
    });
  if (has("ENTER_WAREHOUSE"))
    defs.push({
      key: "wh",
      type: "ENTER_WAREHOUSE",
      label: "DAR ENTRADA A ALMACÉN",
      adminLabel: "Dar entrada a almacén",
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
        adminLabel: `Aprobar aumento ${d.previousQty} → ${d.proposedQty}`,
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
        adminLabel: "Rechazar aumento",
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
      adminLabel: "Cambiar cantidad",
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
      adminLabel: "Poner en HOLD",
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
        adminLabel: `Liberar HOLD: ${h.reason}`,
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
      adminLabel: "No puedo validar (cancelar)",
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
        adminLabel: "Devolución: regresar a inventario",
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
        adminLabel: "Devolución: mandar a retrabajo",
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
        adminLabel: "Devolución: mandar a scrap",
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
      adminLabel: "Mandar a retrabajo",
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
      adminLabel: "Registrar scrap",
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
        adminLabel: `Resolver HOLD a scrap: ${h.reason}`,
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
      adminLabel: "Corregir número de parte",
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
      adminLabel: "Mandar al basurero",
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
      adminLabel: "Reactivar carga",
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
      adminLabel: "Eliminar ya (definitivo)",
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

/** Class set of the confirmation form: the floor keeps its large touch targets. */
type FieldStyles = {
  label: string;
  qty: string;
  select: string;
  input: string;
  textarea: string;
  conv: string;
  convSub: string;
  convNote: string;
  fieldset: string;
  legend: string;
  position: string;
};

const FLOOR_FIELDS: FieldStyles = {
  label: "flex flex-col gap-1 font-semibold",
  qty: "h-16 rounded-control border border-line-strong px-3 text-3xl font-semibold",
  select: "h-14 rounded-control border border-line-strong bg-panel px-2 text-lg",
  input: "h-14 rounded-control border border-line-strong px-3 text-lg",
  textarea: "rounded-control border border-line-strong p-2 text-lg",
  conv: "h-14 rounded-control border border-line-strong px-3 text-2xl font-semibold",
  convSub: "block text-sm font-normal text-ink-2",
  convNote: "text-sm font-semibold text-ink-2",
  fieldset: "grid grid-cols-2 gap-2 rounded-control border border-line p-2",
  legend: "px-1 text-sm font-semibold text-ink-2",
  position: "h-14 rounded-control border border-line-strong px-3 text-xl",
};

const ADMIN_FIELDS: FieldStyles = {
  label: "flex flex-col gap-1 text-xs font-semibold text-ink-2",
  qty: cx(inputClass, "tabular h-10 text-lg font-semibold"),
  select: inputClass,
  input: inputClass,
  textarea: cx(inputClass, "h-auto py-1.5"),
  conv: cx(inputClass, "tabular text-base font-semibold"),
  convSub: "block text-xs font-normal text-ink-3",
  convNote: "text-xs font-semibold text-ink-2",
  fieldset: "grid grid-cols-2 gap-2 rounded-control border border-line p-2",
  legend: "px-1 text-xs font-semibold text-ink-2",
  position: inputClass,
};

/* ───────────── admin sheet: actions grouped by intent ───────────── */

type AdminGroup = "pending" | "location" | "operation" | "material" | "more";

/** Where each action goes on the admin sheet. Unknown actions fall into "Más acciones". */
function adminGroup(def: ActionDef): AdminGroup {
  const k = def.key;
  if (k === "loc-yes" || k === "loc-no") return "location";
  if (k === "relocate") return "operation";
  if (
    k === "hold" ||
    k === "rework" ||
    k === "scrap" ||
    k.startsWith("release-") ||
    k.startsWith("hold-scrap-")
  )
    return "material";
  if (
    k === "convert" ||
    k === "confirm" ||
    k === "qty" ||
    k === "wh" ||
    k === "inc-ok" ||
    k === "inc-no" ||
    k === "restore" ||
    k.startsWith("ret-")
  )
    return "pending";
  return "more"; // pn, cancel, trash, loc-dismiss, purge…
}

const ADMIN_ICON: Record<string, LucideIcon> = {
  convert: Split,
  "loc-yes": MapPinCheck,
  "loc-no": MapPinX,
  "loc-dismiss": BellOff,
  relocate: Move,
  confirm: ClipboardCheck,
  wh: Warehouse,
  "inc-ok": Check,
  "inc-no": X,
  qty: Hash,
  hold: OctagonMinus,
  release: LockOpen,
  "hold-scrap": TriangleAlert,
  cancel: Ban,
  "ret-restock": PackageCheck,
  "ret-rework": RotateCcw,
  "ret-scrap": TriangleAlert,
  rework: RotateCcw,
  scrap: TriangleAlert,
  pn: PenLine,
  trash: Trash2,
  restore: ArchiveRestore,
  purge: Trash2,
};
/** Icon of an admin action (a stable lookup, rendered through createElement). */
function ActionIcon({
  def,
  size,
  className,
}: {
  def: ActionDef;
  size: number;
  className?: string;
}) {
  return createElement(adminIcon(def), { size, "aria-hidden": true, className });
}
function adminIcon(def: ActionDef): LucideIcon {
  if (def.key.startsWith("release-")) return ADMIN_ICON.release;
  if (def.key.startsWith("hold-scrap-")) return ADMIN_ICON["hold-scrap"];
  return ADMIN_ICON[def.key] ?? ClipboardCheck;
}

const adminBtnBase =
  "inline-flex min-h-9 w-full items-center gap-2 rounded-control px-3 py-1.5 text-left text-sm font-semibold transition-colors duration-150 disabled:cursor-not-allowed disabled:opacity-50 motion-reduce:transition-none";
const ADMIN_BTN = {
  primary: cx(adminBtnBase, "bg-brand text-brand-ink hover:bg-brand-dark"),
  secondary: cx(adminBtnBase, "border border-line-strong bg-panel text-brand hover:bg-hover"),
  sensitive: cx(adminBtnBase, "border border-hold/40 bg-panel text-hold hover:bg-hold-bg"),
};

/** Actions that remove pieces or the load: solid red confirmation, warning tone. */
function isCritical(def: ActionDef): boolean {
  return (
    def.type === "RECORD_SCRAP" ||
    def.type === "RESOLVE_HOLD_TO_SCRAP" ||
    def.type === "TRASH_LOAD" ||
    def.type === "PURGE_LOAD" ||
    def.key === "ret-scrap" ||
    def.type === "PLACE_HOLD"
  );
}

/** What the confirmation shows about quantities (no rule here: only what the form already says). */
function impactOf(
  def: ActionDef,
  v: FormValues,
  view: LoadView,
  converted: number,
): { affected: string; result: string | null } {
  const q = view.quantity;
  const n = Number(v.quantity);
  const typed = v.quantity !== "" && Number.isInteger(n);
  const pzs = (x: number) => `${formatQty(x)} pzs`;
  const whole = `Toda la carga (${pzs(q)})`;
  switch (def.type) {
    case "RECORD_SCRAP":
    case "RESOLVE_HOLD_TO_SCRAP":
      return {
        affected: typed ? `${pzs(n)} a scrap` : "Captura la cantidad",
        result: typed && n >= 0 && n <= q ? pzs(q - n) : "—",
      };
    case "START_REWORK":
      return {
        affected: typed ? `${pzs(n)} a retrabajo` : "Captura la cantidad",
        result:
          typed && n > 0 && n < q
            ? `${pzs(q - n)} en esta carga; ${pzs(n)} en carga hija`
            : typed && n === q
              ? "Toda la carga regresa"
              : "—",
      };
    case "CHANGE_QUANTITY":
      return {
        affected: typed ? `${n - q > 0 ? "+" : ""}${formatQty(n - q)} pzs` : "Captura la cantidad",
        result: typed ? (n > q ? `${pzs(n)} (requiere aprobación)` : pzs(n)) : "—",
      };
    case "RESOLVE_INCREASE": {
      const d = view.pendingDiscrepancy;
      if (!d) return { affected: "—", result: null };
      return def.key === "inc-ok"
        ? {
            affected: `+${formatQty(d.proposedQty - d.previousQty)} pzs`,
            result: pzs(d.proposedQty),
          }
        : { affected: "Sin cambio de cantidad", result: pzs(d.previousQty) };
    }
    case "CONVERT":
      return { affected: `${pzs(converted)} a variantes`, result: pzs(q - converted) };
    case "DISPOSITION_RETURN":
      return { affected: whole, result: def.key === "ret-scrap" ? pzs(0) : null };
    case "PLACE_HOLD":
    case "RELEASE_HOLD":
    case "ENTER_WAREHOUSE":
    case "CONFIRM_CYCLE":
    case "RELOCATE":
    case "TRASH_LOAD":
    case "RESTORE_LOAD":
    case "PURGE_LOAD":
      return { affected: whole, result: null };
    default:
      return { affected: "Sin cambio de cantidad", result: null };
  }
}

export function LoadActions({
  view,
  partNumbers = [],
  reasons = [],
  variant = "floor",
  ticketHref,
}: {
  view: LoadView;
  partNumbers?: string[];
  reasons?: CatalogReason[];
  /** "admin": the admin load sheet (compact, grouped by intent). The floor keeps its layout. */
  variant?: "floor" | "admin";
  /** Admin only: "Reimprimir ticket" link, shown with the operation actions. */
  ticketHref?: string;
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
  const admin = variant === "admin";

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
                    : `${(admin ? def.adminLabel : def.label).replace(/\s+/g, " ")} — registrado.`,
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

  /** The confirmation form's fields (same fields, checks and values on the floor and in admin). */
  function renderFields(S: FieldStyles) {
    if (!open) return null;
    return (
      <>
        {open.fields?.includes("quantity") && (
          <label className={S.label}>
            {open.quantityLabel ?? "Cantidad física contada"}
            <input
              autoFocus
              inputMode="numeric"
              pattern="[0-9]*"
              value={values.quantity}
              onChange={(e) =>
                setValues({ ...values, quantity: e.target.value.replace(/\D/g, "") })
              }
              className={S.qty}
            />
          </label>
        )}
        {open.fields?.includes("whereIs") && (
          <>
            <label className={S.label}>
              ¿Dónde se encuentra la carga?
              <select
                value={values.whereIs}
                onChange={(e) => setValues({ ...values, whereIs: e.target.value })}
                className={S.select}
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
              <label className={S.label}>
                Lugar
                <input
                  value={values.wherePlace}
                  onChange={(e) => setValues({ ...values, wherePlace: e.target.value })}
                  className={S.input}
                />
              </label>
            )}
          </>
        )}
        {open.fields?.includes("relocateTo") && (
          <label className={S.label}>
            Dónde queda la carga
            <select
              value={values.relocateTo}
              onChange={(e) => setValues({ ...values, relocateTo: e.target.value })}
              className={S.select}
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
          <label className={S.label}>
            Proceso al que regresa
            <select
              value={values.returnTo}
              onChange={(e) => setValues({ ...values, returnTo: e.target.value })}
              className={S.select}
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
          <label className={S.label}>
            Número de parte correcto
            <select
              value={values.partNumber}
              onChange={(e) => setValues({ ...values, partNumber: e.target.value })}
              className={S.select}
            >
              <option value="">— Elige —</option>
              {partNumbers.map((pn) => (
                <option key={pn}>{pn}</option>
              ))}
            </select>
          </label>
        )}
        {open.fields?.includes("reason") && catalogOf && (
          <label className={S.label}>
            {open.reasonLabel ?? "Motivo"}
            <select
              value={values.reasonId}
              onChange={(e) => setValues({ ...values, reasonId: e.target.value })}
              className={S.select}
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
          <label className={S.label}>
            {open.reasonLabel ?? "Motivo"}
            <input
              autoFocus={!open.fields.includes("quantity")}
              value={values.reason}
              maxLength={200}
              onChange={(e) => setValues({ ...values, reason: e.target.value })}
              className={S.input}
            />
          </label>
        )}
        {open.fields?.includes("comment") && (
          <label className={S.label}>
            {open.type === "RELEASE_HOLD" ? "Comentario" : "Comentario (opcional)"}
            <textarea
              value={values.comment}
              maxLength={1000}
              rows={2}
              onChange={(e) => setValues({ ...values, comment: e.target.value })}
              className={S.textarea}
            />
          </label>
        )}
        {open.fields?.includes("conversion") && (
          <div className="flex flex-col gap-2">
            {view.conversionOptions.map((o, i) => (
              <label key={o.partNumber} className={S.label}>
                <span>
                  <span className="font-mono">{o.partNumber}</span>
                  <span className={S.convSub}>Sigue: {o.next}</span>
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
                  className={S.conv}
                />
              </label>
            ))}
            <p className={S.convNote}>
              Carga: {formatQty(view.quantity)} pzs · a variantes: {formatQty(convertedTotal)} ·
              quedan de {view.partNumber}: {formatQty(view.quantity - convertedTotal)}
            </p>
          </div>
        )}
        {open.fields?.includes("placement") && (
          <fieldset className={S.fieldset}>
            <legend className={S.legend}>1 caja · {formatQty(view.quantity)} pzs</legend>
            <label className={cx("col-span-2", S.label)}>
              Rack / área
              <select
                value={values.placement.place}
                onChange={(e) =>
                  setValues({ ...values, placement: { place: e.target.value, position: "" } })
                }
                className={S.select}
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
              <label className={S.label}>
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
                  className={S.position}
                />
              </label>
            )}
          </fieldset>
        )}
        {open.fields?.includes("password") && (
          <label className={S.label}>
            Tu contraseña
            <input
              type="password"
              autoComplete="current-password"
              autoFocus={!open.fields.includes("reason")}
              value={values.password}
              maxLength={200}
              onChange={(e) => setValues({ ...values, password: e.target.value })}
              className={S.input}
            />
          </label>
        )}
        {open.fields?.includes("note") && (
          <label className={S.label}>
            {open.noteLabel ?? "Nota de resolución"}
            <input
              autoFocus
              value={values.note}
              maxLength={500}
              onChange={(e) => setValues({ ...values, note: e.target.value })}
              className={S.input}
            />
          </label>
        )}
      </>
    );
  }

  if (readOnly) return null; // ADMIN_READONLY: no actions
  if (admin)
    return (
      <AdminActions
        view={view}
        defs={defs}
        open={open}
        values={values}
        outcome={outcome}
        formError={formError}
        pending={pending}
        convertedTotal={convertedTotal}
        ticketHref={ticketHref}
        onOpen={openAction}
        onClose={() => setOpen(null)}
        onSend={send}
        onDismissOutcome={() => setOutcome(null)}
        onRefresh={() => {
          setOutcome(null);
          router.refresh();
        }}
        fields={renderFields(ADMIN_FIELDS)}
      />
    );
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
          {renderFields(FLOOR_FIELDS)}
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

const GROUP_TITLE: Record<Exclude<AdminGroup, "more">, string> = {
  pending: "Pendiente de la carga",
  location: "Validación de ubicación",
  operation: "Operación",
  material: "Control de material",
};

function AdminActions({
  view,
  defs,
  open,
  values,
  outcome,
  formError,
  pending,
  convertedTotal,
  ticketHref,
  onOpen,
  onClose,
  onSend,
  onDismissOutcome,
  onRefresh,
  fields,
}: {
  view: LoadView;
  defs: ActionDef[];
  open: ActionDef | null;
  values: FormValues;
  outcome: Outcome | null;
  formError: string | null;
  pending: boolean;
  convertedTotal: number;
  ticketHref?: string;
  onOpen: (d: ActionDef) => void;
  onClose: () => void;
  onSend: () => void;
  onDismissOutcome: () => void;
  onRefresh: () => void;
  fields: ReactNode;
}) {
  const by = (g: AdminGroup) => defs.filter((d) => adminGroup(d) === g);
  const holdFlow = view.requirement.kind === "RELEASE_HOLD";

  function button(d: ActionDef, primary = false) {
    const cls = primary
      ? ADMIN_BTN.primary
      : d.tone === "danger"
        ? ADMIN_BTN.sensitive
        : ADMIN_BTN.secondary;
    return (
      <button
        key={d.key}
        type="button"
        onClick={() => onOpen(d)}
        disabled={pending}
        className={cls}
      >
        <ActionIcon def={d} size={16} className="shrink-0" />
        <span className="min-w-0 break-words">{d.adminLabel}</span>
      </button>
    );
  }

  const pendingDefs = by("pending");
  const location = by("location");
  const material = by("material");
  const operation = by("operation");
  const more = by("more");
  const nothing = defs.length === 0 && !ticketHref;

  return (
    <div className="flex flex-col gap-3" aria-live="polite">
      {outcome?.kind === "success" && (
        <Banner tone="success" role="status">
          <div className="flex items-start gap-2">
            <p className="flex-1 font-semibold">{outcome.message}</p>
            <button
              type="button"
              onClick={onDismissOutcome}
              aria-label="Cerrar aviso"
              className="text-ok hover:text-ink"
            >
              <X size={14} aria-hidden />
            </button>
          </div>
          {outcome.links && (
            <ul className="mt-1.5 flex flex-col gap-1">
              {outcome.links.map((l) => (
                <li key={l.href}>
                  <Link href={l.href} className="font-mono text-xs font-semibold underline">
                    Imprimir {l.label}
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Banner>
      )}
      {outcome?.kind === "error" && (
        <Banner tone="critical">
          <p className="font-semibold whitespace-pre-line">{outcome.message}</p>
          {outcome.stale && (
            <button type="button" onClick={onRefresh} className={cx(btnSecondary, "mt-1.5")}>
              <RefreshCw size={14} aria-hidden /> Actualizar información
            </button>
          )}
        </Banner>
      )}
      {outcome?.kind === "network" && (
        <Banner tone="warning">
          <p className="font-semibold">Sin respuesta del servidor. No sabemos si se registró.</p>
          <p className="text-xs">Reintentar es seguro: no se duplicará.</p>
          <button
            type="button"
            onClick={onSend}
            disabled={pending}
            className={cx(btnSecondary, "mt-1.5")}
          >
            <RefreshCw size={14} aria-hidden className={pending ? "animate-spin" : undefined} />
            {pending ? "Reintentando…" : "Reintentar"}
          </button>
        </Banner>
      )}

      {nothing && (
        <EmptyState>
          {view.mainBlockedReason ?? "No hay acciones disponibles para tu rol en esta carga."}
        </EmptyState>
      )}

      {location.length > 0 && (
        <ActionGroup title={GROUP_TITLE.location}>
          <p className="text-xs text-ink-2">
            Confirma que la carga se encuentra físicamente en el proceso indicado antes de
            validarla.
          </p>
          {view.requirement.kind === "CONFIRM_LOCATION" && (
            <p className="text-sm font-semibold text-ink">{view.requirement.step}</p>
          )}
          {location.map((d) => button(d, d.key === "loc-yes"))}
        </ActionGroup>
      )}

      {pendingDefs.length > 0 && (
        <ActionGroup title={GROUP_TITLE.pending}>
          {pendingDefs.map((d, i) => button(d, d.tone === "primary" && i === 0))}
        </ActionGroup>
      )}

      {(operation.length > 0 || ticketHref) && (
        <ActionGroup title={GROUP_TITLE.operation}>
          {ticketHref && (
            <Link href={ticketHref} className={ADMIN_BTN.secondary}>
              <Printer size={16} aria-hidden className="shrink-0" />
              Reimprimir ticket
            </Link>
          )}
          {operation.map((d) => button(d))}
        </ActionGroup>
      )}

      {material.length > 0 && (
        <ActionGroup title={GROUP_TITLE.material}>
          {material.map((d) =>
            button(d, holdFlow && d.key.startsWith("release-") && pendingDefs.length === 0),
          )}
        </ActionGroup>
      )}

      {more.length > 0 && <MoreActions defs={more} disabled={pending} onOpen={onOpen} />}

      {open && (
        <ConfirmDialog
          def={open}
          view={view}
          values={values}
          convertedTotal={convertedTotal}
          formError={formError}
          pending={pending}
          onClose={onClose}
          onSend={onSend}
        >
          {fields}
        </ConfirmDialog>
      )}
    </div>
  );
}

function ActionGroup({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-1.5" aria-label={title}>
      <h3 className="text-xs font-semibold text-ink-3">{title}</h3>
      {children}
    </section>
  );
}

function MoreActions({
  defs,
  disabled,
  onOpen,
}: {
  defs: ActionDef[];
  disabled: boolean;
  onOpen: (d: ActionDef) => void;
}) {
  const [show, setShow] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!show) return;
    const close = (e: MouseEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setShow(false);
    };
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setShow(false);
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", esc);
    };
  }, [show]);
  return (
    <div ref={box} className="relative">
      <button
        type="button"
        aria-haspopup="menu"
        aria-expanded={show}
        disabled={disabled}
        onClick={() => setShow((s) => !s)}
        className={ADMIN_BTN.secondary}
      >
        <Ellipsis size={16} aria-hidden className="shrink-0" />
        <span className="flex-1">Más acciones</span>
        <ChevronDown
          size={15}
          aria-hidden
          className={cx("shrink-0 transition-transform", show && "rotate-180")}
        />
      </button>
      {show && (
        <ul
          role="menu"
          aria-label="Más acciones"
          className="absolute right-0 left-0 z-20 mt-1 flex flex-col rounded-control border border-line bg-panel py-1 shadow-float"
        >
          {defs.map((d) => {
            return (
              <li key={d.key} role="none">
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setShow(false);
                    onOpen(d);
                  }}
                  className={cx(
                    "flex w-full items-center gap-2 px-3 py-2 text-left text-sm font-medium hover:bg-hover",
                    d.tone === "danger" ? "text-hold" : "text-ink",
                  )}
                >
                  <ActionIcon def={d} size={15} className="shrink-0" />
                  {d.adminLabel}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

function ConfirmDialog({
  def,
  view,
  values,
  convertedTotal,
  formError,
  pending,
  onClose,
  onSend,
  children,
}: {
  def: ActionDef;
  view: LoadView;
  values: FormValues;
  convertedTotal: number;
  formError: string | null;
  pending: boolean;
  onClose: () => void;
  onSend: () => void;
  children: ReactNode;
}) {
  const critical = isCritical(def);
  const impact = impactOf(def, values, view, convertedTotal);
  const invalid = def.check?.(values) ?? null;
  useEffect(() => {
    const esc = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !pending) onClose();
    };
    document.addEventListener("keydown", esc);
    return () => document.removeEventListener("keydown", esc);
  }, [pending, onClose]);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-ink/40 p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="confirm-title"
        className="flex max-h-[90vh] w-full max-w-lg flex-col overflow-hidden rounded-card border border-line bg-panel shadow-float"
      >
        <header className="flex items-start gap-2 border-b border-line px-4 py-3">
          <ActionIcon
            def={def}
            size={18}
            className={cx(
              "mt-0.5 shrink-0",
              critical || def.tone === "danger" ? "text-hold" : "text-brand",
            )}
          />
          <div className="min-w-0 flex-1">
            <h2 id="confirm-title" className="text-[15px] font-semibold text-ink">
              {def.adminLabel}
            </h2>
            <p className="text-xs text-ink-3">
              Revisa los datos y confirma. Queda en el historial.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={pending}
            aria-label="Cerrar"
            className="text-ink-3 hover:text-ink"
          >
            <X size={16} aria-hidden />
          </button>
        </header>
        <div className="flex flex-col gap-3 overflow-y-auto px-4 py-3">
          <dl className="grid grid-cols-2 gap-x-4 gap-y-1.5 rounded-control bg-surface-2 px-3 py-2 text-[13px]">
            <div>
              <dt className="text-xs text-ink-3">Carga</dt>
              <dd className="font-mono font-semibold">{view.displayCode}</dd>
            </div>
            <div>
              <dt className="text-xs text-ink-3">Número de parte</dt>
              <dd className="font-mono font-semibold">{view.partNumber}</dd>
            </div>
            <div>
              <dt className="text-xs text-ink-3">Cantidad actual</dt>
              <dd className="tabular font-semibold">{formatQty(view.quantity)} pzs</dd>
            </div>
            <div>
              <dt className="text-xs text-ink-3">Cantidad afectada</dt>
              <dd className="tabular font-semibold">{impact.affected}</dd>
            </div>
            {impact.result !== null && (
              <div className="col-span-2">
                <dt className="text-xs text-ink-3">Resultante</dt>
                <dd className="tabular font-semibold">{impact.result}</dd>
              </div>
            )}
          </dl>
          {children}
          {invalid ? (
            <p className="text-xs text-ink-3">
              Completa los campos obligatorios para ver la consecuencia.
            </p>
          ) : (
            <Banner tone={critical ? "warning" : "info"} role="status">
              <span className="font-semibold">Consecuencia: </span>
              {def.confirmText(values)}
            </Banner>
          )}
          {formError && (
            <p role="alert" className="text-sm font-semibold text-hold">
              {formError}
            </p>
          )}
        </div>
        <footer className="flex flex-wrap justify-end gap-2 border-t border-line px-4 py-3">
          <button
            type="button"
            onClick={onClose}
            disabled={pending}
            autoFocus={!def.fields?.length}
            className={btnSecondary}
          >
            Cancelar
          </button>
          <button
            type="button"
            onClick={onSend}
            disabled={pending}
            aria-busy={pending}
            className={critical ? btnDangerSolid : btnPrimary}
          >
            {pending ? (
              <>
                <LoaderCircle size={15} aria-hidden className="animate-spin" /> Enviando…
              </>
            ) : (
              `Confirmar: ${def.adminLabel}`
            )}
          </button>
        </footer>
      </div>
    </div>
  );
}
