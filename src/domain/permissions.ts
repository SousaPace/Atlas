import { DomainError } from "./errors";
import { ROLE_LABELS, type Role } from "./states";

/**
 * SINGLE SOURCE OF TRUTH for authorization. The server checks every action against this
 * matrix; the UI reads the same matrix only to decide what to show.
 *
 * Empty arrays are deliberate: the business rule is not defined yet (BUSINESS RULE REQUIRED,
 * see docs/DESIGN.md §8.2). Nobody can perform those actions until the owner decides.
 */
export const PERMISSIONS = {
  "load.view": ["ADMIN", "CYCLE_COUNTER", "QUALITY", "FORKLIFT", "WAREHOUSE", "RCV"],
  "load.create": ["CYCLE_COUNTER"], // BR-08
  "ticket.print": ["CYCLE_COUNTER"], // BR-08
  "cycle.confirm": ["CYCLE_COUNTER"], // BR-07
  "cycle.changeQuantity": ["CYCLE_COUNTER"], // BR-07
  "cycle.cancel": ["CYCLE_COUNTER"], // BR-07
  "quantity.resolveIncrease": ["ADMIN"], // BR-17 (V1)
  "quality.seal": ["QUALITY"], // BR-05
  "load.move": ["FORKLIFT"], // BR-22: only records the physical move; validates nothing
  "hold.place": ["CYCLE_COUNTER", "QUALITY", "ADMIN"], // BR-06
  "hold.release": ["QUALITY", "ADMIN"], // BR-06
  "rcv.approve": ["RCV"],
  "rcv.reject": ["RCV"], // BR-12: rejection always places a HOLD
  "warehouse.enter": ["WAREHOUSE"],
  "load.link": [], // BR-20 — BUSINESS RULE REQUIRED
  "rework.request": [], // BR-20 — BUSINESS RULE REQUIRED
  "rework.authorize": [], // BR-20 — BUSINESS RULE REQUIRED
  "admin.view": ["ADMIN"],
  "stats.view": ["ADMIN"],
  "config.manage": ["ADMIN"],
} as const satisfies Record<string, readonly Role[]>;

export type Action = keyof typeof PERMISSIONS;

export const ACTION_LABELS: Record<Action, string> = {
  "load.view": "consultar cargas",
  "load.create": "crear cargas",
  "ticket.print": "imprimir tickets",
  "cycle.confirm": "confirmar conteo (sello Cycle Counter)",
  "cycle.changeQuantity": "cambiar cantidad",
  "cycle.cancel": "cancelar validación",
  "quantity.resolveIncrease": "aprobar/rechazar aumentos de cantidad",
  "quality.seal": "dar sello de Calidad",
  "load.move": "mover cargas",
  "hold.place": "colocar HOLD",
  "hold.release": "liberar HOLD",
  "rcv.approve": "aprobar RCV",
  "rcv.reject": "rechazar en RCV",
  "warehouse.enter": "dar entrada a almacén",
  "load.link": "enlazar cargas",
  "rework.request": "solicitar retrabajo",
  "rework.authorize": "autorizar retrabajo",
  "admin.view": "ver administración",
  "stats.view": "ver estadísticas",
  "config.manage": "cambiar configuración",
};

export function can(role: Role, action: Action): boolean {
  return (PERMISSIONS[action] as readonly Role[]).includes(role);
}

export function assertCan(role: Role, action: Action): void {
  if (can(role, action)) return;
  const allowed = PERMISSIONS[action] as readonly Role[];
  const who =
    allowed.length === 0
      ? "Esta acción todavía no tiene un rol autorizado definido."
      : `Solo puede hacerlo: ${allowed.map((r) => ROLE_LABELS[r]).join(", ")}.`;
  throw new DomainError(
    "FORBIDDEN",
    `Tu rol (${ROLE_LABELS[role]}) no puede ${ACTION_LABELS[action]}. ${who}`,
    {
      role,
      action,
    },
  );
}
