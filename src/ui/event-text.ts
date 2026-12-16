import { EVENT_LABELS, type LoadEventPayloads, type LoadEventType } from "@/domain/events";
import { formatDateTime } from "./format";

const fmt = (n: number) => new Intl.NumberFormat("es-MX").format(n);
const signed = (n: number) => (n > 0 ? `+${fmt(n)}` : fmt(n));

/**
 * Human sentence for a stored event (timeline, activity feed). Unknown/legacy payloads fall back
 * to the label so old history always renders.
 */
export function describeEvent(type: string, payload: unknown): { title: string; detail: string } {
  const title = EVENT_LABELS[type as LoadEventType] ?? type;
  try {
    return { title, detail: detail(type as LoadEventType, payload as never) };
  } catch {
    return { title, detail: "" };
  }
}

function detail<T extends LoadEventType>(type: T, p: LoadEventPayloads[T]): string {
  switch (type) {
    case "LOAD_CREATED": {
      const q = p as LoadEventPayloads["LOAD_CREATED"];
      return `${q.partNumber} · SO ${q.shopOrderNumber} · ${fmt(q.quantity)} pzs · ruta ${q.route.map((r) => r.processCode).join(" → ")}`;
    }
    case "SHOP_ORDER_PN_DIFFERS": {
      const q = p as LoadEventPayloads["SHOP_ORDER_PN_DIFFERS"];
      return `SO ${q.shopOrderNumber} ya tenía cargas de ${q.otherPartNumbers.join(", ")}; esta es ${q.partNumber}`;
    }
    case "TICKET_PRINTED": {
      const q = p as LoadEventPayloads["TICKET_PRINTED"];
      return `${q.reprint ? "Reimpresión" : "Primera impresión"} · ${q.format}`;
    }
    case "CYCLE_SEALED":
    case "QUALITY_SEALED": {
      const q = p as LoadEventPayloads["CYCLE_SEALED"];
      return `Proceso ${q.processCode} · ${fmt(q.quantity)} pzs`;
    }
    case "PROCESS_COMPLETED":
      return `Proceso ${(p as LoadEventPayloads["PROCESS_COMPLETED"]).processCode}`;
    case "PROCESS_MOVED":
    case "PRE_WAREHOUSE_ENTERED":
    case "WAREHOUSE_ENTERED": {
      // Events recorded before BR-22 labels existed: destination is implied by the event type.
      const implied: Record<string, string | undefined> = {
        PRE_WAREHOUSE_ENTERED: "Pre-almacén",
        WAREHOUSE_ENTERED: "Almacén",
      };
      const q = p as {
        from?: string;
        to?: string;
        fromProcessCode?: string;
        toProcessCode?: string;
      };
      // BR-54: "Pre-almacén" in recorded payloads is now shown as the warehouse entry step.
      const shown = (x: string) => (x === "Pre-almacén" ? "Almacén (por confirmar entrada)" : x);
      if (type === "WAREHOUSE_ENTERED") return "Almacén confirmó que llegó";
      const from = q.from ?? q.fromProcessCode ?? "?";
      return `${shown(from)} → ${shown(q.to ?? q.toProcessCode ?? implied[type] ?? "?")}`;
    }
    case "LOCATION_CONFIRMED":
      return `Confirmó que la carga está en ${(p as LoadEventPayloads["LOCATION_CONFIRMED"]).place}`;
    case "LOAD_MISPLACED_REPORTED": {
      const q = p as LoadEventPayloads["LOAD_MISPLACED_REPORTED"];
      return `Debía estar en ${q.expectedLabel}; está en ${q.reportedLabel}${q.note ? ` · ${q.note}` : ""}`;
    }
    case "MISPLACEMENT_DISMISSED":
      return (p as LoadEventPayloads["MISPLACEMENT_DISMISSED"]).note;
    case "STEP_FILLED_BY_ADMIN": {
      const q = p as LoadEventPayloads["STEP_FILLED_BY_ADMIN"];
      return `Proceso ${q.processCode} · ${fmt(q.quantity)} pzs`;
    }
    case "LOAD_RELOCATED": {
      const q = p as LoadEventPayloads["LOAD_RELOCATED"];
      return `${q.from} → ${q.to} · ${q.note}`;
    }
    case "SHIP_STEP_COMPLETED": {
      const q = p as LoadEventPayloads["SHIP_STEP_COMPLETED"];
      return `${q.processCode} · ${q.shipmentNumber} · andén ${q.dock}`;
    }
    case "SHIP_STEP_REOPENED": {
      const q = p as LoadEventPayloads["SHIP_STEP_REOPENED"];
      return `${q.processCode} · ${q.reason}`;
    }
    case "VALIDATION_CANCELLED":
      return `Motivo: ${(p as LoadEventPayloads["VALIDATION_CANCELLED"]).reason}`;
    case "QUANTITY_ADJUSTED": {
      const q = p as LoadEventPayloads["QUANTITY_ADJUSTED"];
      const why = q.cause === "INCREASE_APPROVED" ? "aumento aprobado" : "conteo CC";
      return `${fmt(q.from)} → ${fmt(q.to)} (${signed(q.delta)}) · ${why}${q.processCode ? ` · proceso ${q.processCode}` : ""}${q.reason ? ` · ${q.reason}` : ""}`;
    }
    case "QUANTITY_INCREASE_REQUESTED": {
      const q = p as LoadEventPayloads["QUANTITY_INCREASE_REQUESTED"];
      return `${fmt(q.from)} → ${fmt(q.proposed)} (${signed(q.delta)}) · ${q.reason}`;
    }
    case "QUANTITY_INCREASE_REJECTED": {
      const q = p as LoadEventPayloads["QUANTITY_INCREASE_REJECTED"];
      return `Se conserva ${fmt(q.from)} (propuesto ${fmt(q.proposed)}) · ${q.note}`;
    }
    case "HOLD_CREATED": {
      const q = p as LoadEventPayloads["HOLD_CREATED"];
      return `${q.reason} · ${q.location}${q.comment ? ` · ${q.comment}` : ""}`;
    }
    case "HOLD_RELEASED":
      return (p as LoadEventPayloads["HOLD_RELEASED"]).comment;
    case "RCV_APPROVED":
      return (p as LoadEventPayloads["RCV_APPROVED"]).comment ?? "";
    case "RCV_REJECTED":
      return `Motivo: ${(p as LoadEventPayloads["RCV_REJECTED"]).reason}`;
    case "LOAD_DEPLETED":
      return `Motivo: ${(p as LoadEventPayloads["LOAD_DEPLETED"]).reason}`;
    case "LOAD_CONVERTED": {
      const q = p as LoadEventPayloads["LOAD_CONVERTED"];
      const outs = q.outputs.map((o) => `${o.childCode} ${o.partNumber} ${fmt(o.quantity)} pzs`);
      return `En ${q.processCode}: ${outs.join(" · ")} · quedan ${fmt(q.to)} pzs`;
    }
    case "LOAD_CONVERSION_CREATED": {
      const q = p as LoadEventPayloads["LOAD_CONVERSION_CREATED"];
      return `${q.partNumber} · ${fmt(q.quantity)} pzs de ${q.parentCode} (${q.parentPartNumber}) en ${q.atProcessCode} · SO ${q.shopOrderNumber}`;
    }
    case "LOAD_TRASHED": {
      const q = p as LoadEventPayloads["LOAD_TRASHED"];
      return `Motivo: ${q.reason} · se elimina por completo el ${formatDateTime(q.purgeAt)} si nadie la reactiva`;
    }
    case "LOAD_RESTORED":
      return (p as LoadEventPayloads["LOAD_RESTORED"]).comment ?? "";
    default:
      return "";
  }
}
