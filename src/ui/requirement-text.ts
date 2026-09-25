import type { Requirement } from "@/domain/load/status";

/** Plain-language "what this load needs next", shown to every role. */
export function requirementText(r: Requirement): string {
  switch (r.kind) {
    case "CYCLE_SEAL":
      return `Falta validación de Cycle Counter en ${r.step}.`;
    case "QUALITY_SEAL":
      return `Falta sello de Calidad en ${r.step}.`;
    case "MOVE":
      return `Lista para mover a ${r.to}.`;
    case "RCV":
      return "En pre-almacén: falta revisión de RCV.";
    case "WAREHOUSE_ENTRY":
      return "RCV aprobado: lista para entrada a almacén.";
    case "RELEASE_HOLD":
      return "En HOLD: Calidad o Admin deben liberarla.";
    case "RESOLVE_DISCREPANCY":
      return "Bloqueada: aumento de cantidad pendiente de aprobación de Admin.";
    case "NONE":
      return "Sin acciones pendientes.";
  }
}
