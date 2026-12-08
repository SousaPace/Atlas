import type { Flag, LineStatus } from "@/domain/inventory/reconcile";

/** Shared by the reconciliation screen and its Excel export, so both say the same thing. */
export const LINE_STATUS_LABELS: Record<LineStatus, string> = {
  MATCH: "Coincide",
  SHORTAGE: "Faltante",
  OVERAGE: "Sobrante",
  NOT_COUNTED: "No contada",
  UNREGISTERED: "No registrada",
  PENDING: "Pendiente (duplicado)",
};

export const FLAG_LABELS: Record<Flag, string> = {
  DUPLICATE_SAME_LOCATION: "Posible doble conteo",
  DUPLICATE_OTHER_LOCATION: "Contada en 2+ localizaciones",
  WRONG_LOCATION: "Fuera de su localización",
  MOVED_DURING_COUNT: "Cambió durante el conteo",
  CREATED_AFTER_CUTOFF: "Creada después del corte",
  INACTIVE_IN_ATLAS: "Inactiva en ATLAS",
  UNKNOWN_CODE: "Código desconocido",
};
