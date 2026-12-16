import type { Requirement } from "@/domain/load/status";
import { formatDateTime } from "./format";

/** Plain-language "what this load needs next", shown to every role. */
export function requirementText(r: Requirement): string {
  switch (r.kind) {
    case "MISPLACED":
      return `Reportada fuera de lugar: debía estar en ${r.expected} y está en ${r.reported}. Administración debe acomodarla.`;
    case "CONFIRM_LOCATION":
      return r.moves
        ? `Siguiente proceso: ${r.step}. El Cycle Counter confirma que la carga llegó ahí antes de contarla.`
        : `El Cycle Counter confirma que la carga está en ${r.step} antes de contarla.`;
    case "CYCLE_SEAL":
      return `Falta validación de Cycle Counter en ${r.step}.`;
    case "WAREHOUSE_ENTRY":
      return "Ruta terminada: falta confirmar su entrada a almacén.";
    case "RELEASE_HOLD":
      return "En HOLD: Cycle Counter o Admin deben liberarla.";
    case "RESOLVE_DISCREPANCY":
      return "Bloqueada: aumento de cantidad pendiente de aprobación de Admin.";
    case "TRASHED":
      return `En el basurero: se elimina por completo el ${formatDateTime(r.purgeAt)} si nadie la reactiva.`;
    case "NONE":
      return "Sin acciones pendientes.";
  }
}
