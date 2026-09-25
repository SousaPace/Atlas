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
  "ticket.print": ["CYCLE_COUNTER", "WAREHOUSE", "ADMIN"], // BR-27 (scope per role in the domain)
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
  "load.link": ["FORKLIFT"], // BR-20
  "rework.start": ["QUALITY", "ADMIN"], // BR-20: request+authorize; ADMIN as administrative exception
  "scrap.record": ["QUALITY", "ADMIN"], // CC records quantity LOSS, never SCRAP
  "hold.resolveToScrap": ["QUALITY", "ADMIN"], // explicit, audited HOLD resolution to scrap
  "shipment.manage": ["WAREHOUSE", "ADMIN"], // BR-13: WAREHOUSE normal flow, ADMIN intervention
  "return.register": ["QUALITY"], // BR-14
  "return.disposition": ["QUALITY"], // BR-14
  "pn.correct": ["ADMIN"], // BR-11
  "admin.view": ["ADMIN"],
  "stats.view": ["ADMIN"],
  "config.manage": ["ADMIN"],
} as const satisfies Record<string, readonly Role[]>;

export type Action = keyof typeof PERMISSIONS;

export const ACTION_LABELS: Record<Action, string> = {
  "load.view": "consultar cargas",
  "load.create": "crear cargas",
  "ticket.print": "imprimir o reimprimir tickets",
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
  "rework.start": "solicitar/autorizar retrabajo",
  "scrap.record": "registrar scrap",
  "hold.resolveToScrap": "resolver un HOLD mandando a scrap",
  "shipment.manage": "crear y cerrar embarques",
  "return.register": "registrar devoluciones",
  "return.disposition": "decidir la disposición de devoluciones",
  "pn.correct": "corregir número de parte",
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
