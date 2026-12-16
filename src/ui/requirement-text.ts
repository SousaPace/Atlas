import type { Requirement } from "@/domain/load/status";
import { formatDateTime } from "./format";

/** Plain-language "what this load needs next", shown to every role. */
export function requirementText(r: Requirement): string {
  switch (r.kind) {
    case "CYCLE_SEAL":
      return `Falta validación de Cycle Counter en ${r.step}.`;
    case "QUALITY_SEAL":
      return `Falta sello de Calidad en ${r.step}.`;
    case "MOVE":
      return `Lista para mover a ${r.to}.`;
    case "WAREHOUSE_ENTRY":
      return "Ruta terminada: falta confirmar su entrada a almacén.";
    case "RELEASE_HOLD":
      return "En HOLD: Calidad o Admin deben liberarla.";
    case "RESOLVE_DISCREPANCY":
      return "Bloqueada: aumento de cantidad pendiente de aprobación de Admin.";
    case "TRASHED":
      return `En el basurero: se elimina por completo el ${formatDateTime(r.purgeAt)} si nadie la reactiva.`;
    case "NONE":
      return "Sin acciones pendientes.";
  }
}
