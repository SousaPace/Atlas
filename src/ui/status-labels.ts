import type { DisplayStatus } from "@/domain/load/status";

/** Text of each visual load status (badge and exports say the same). */
export const DISPLAY_STATUS_LABELS: Record<DisplayStatus, string> = {
  OK: "OK",
  HOLD: "HOLD",
  BLOCKED: "BLOQUEADA",
  REWORK: "RETRABAJO",
  WAITING: "EN ESPERA",
  COMPLETED: "EN ALMACÉN",
  CLOSED: "CERRADA",
  DEPLETED: "VACÍA (0)",
  TRASHED: "EN BASURERO",
};
