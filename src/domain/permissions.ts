import { DomainError } from "./errors";
import { ROLE_LABELS, type Role } from "./states";

/**
 * SINGLE SOURCE OF TRUTH for authorization. The server checks every action against this
 * matrix; the UI reads the same matrix only to decide what to show.
 *
 * Empty arrays are deliberate: the business rule is not defined yet (BUSINESS RULE REQUIRED,
 * see docs/DESIGN.md §8.2). Nobody can perform those actions until the owner decides.
 *
 * SUPERADMIN can do everything, everywhere (owner's decision, 2026-12-08): it is in every list,
 * and wherever the domain grants ADMIN something by role it uses hasAdminAuthority().
 */
export const PERMISSIONS = {
  "load.view": [
    "ADMIN",
    "ADMIN_READONLY",
    "CYCLE_COUNTER",
    "QUALITY",
    "FORKLIFT",
    "WAREHOUSE",
    "RCV",
    "SUPERADMIN",
  ],
  "load.create": ["CYCLE_COUNTER", "SUPERADMIN"], // BR-08
  "ticket.print": ["CYCLE_COUNTER", "WAREHOUSE", "ADMIN", "SUPERADMIN"], // BR-27 (scope per role in the domain)
  "cycle.confirm": ["CYCLE_COUNTER", "SUPERADMIN"], // BR-07
  "cycle.changeQuantity": ["CYCLE_COUNTER", "SUPERADMIN"], // BR-07
  "cycle.cancel": ["CYCLE_COUNTER", "SUPERADMIN"], // BR-07
  "quantity.resolveIncrease": ["ADMIN", "SUPERADMIN"], // BR-17 (V1)
  "quality.seal": ["QUALITY", "SUPERADMIN"], // BR-05
  "load.move": ["FORKLIFT", "SUPERADMIN"], // BR-22: only records the physical move; validates nothing
  "hold.place": ["CYCLE_COUNTER", "QUALITY", "ADMIN", "SUPERADMIN"], // BR-06
  "hold.release": ["QUALITY", "ADMIN", "SUPERADMIN"], // BR-06
  "warehouse.enter": ["WAREHOUSE", "SUPERADMIN"],
  "load.link": ["FORKLIFT", "SUPERADMIN"], // BR-20
  "rework.start": ["QUALITY", "ADMIN", "SUPERADMIN"], // BR-20: request+authorize; ADMIN as administrative exception
  "scrap.record": ["QUALITY", "ADMIN", "SUPERADMIN"], // CC records quantity LOSS, never SCRAP
  "hold.resolveToScrap": ["QUALITY", "ADMIN", "SUPERADMIN"], // explicit, audited HOLD resolution to scrap
  "shipment.manage": ["WAREHOUSE", "ADMIN", "SUPERADMIN"], // BR-13: WAREHOUSE normal flow, ADMIN intervention
  // BR-52: scan a planned load onto the truck at the dock (forklift drivers load the trucks)
  "shipment.load": ["FORKLIFT", "WAREHOUSE", "ADMIN", "SUPERADMIN"],
  // BR-52: mark it shipped once loaded and printed (forklift drivers close it at the dock)
  "shipment.ship": ["FORKLIFT", "WAREHOUSE", "ADMIN", "SUPERADMIN"],
  "return.register": ["QUALITY", "SUPERADMIN"], // BR-14
  "return.disposition": ["QUALITY", "SUPERADMIN"], // BR-14
  "pn.correct": ["ADMIN", "SUPERADMIN"], // BR-11
  "load.convert": ["CYCLE_COUNTER", "SUPERADMIN"], // BR-46: base part → -M# variants at machining
  "load.trash": ["ADMIN", "SUPERADMIN"], // BR-45: send to trash, restore, purge (password required)
  // FG/WIP warehouse boxes (taken over from Argos 2026-12-11, same roles that captured there)
  "warehouse.boxes.view": [
    "ADMIN",
    "ADMIN_READONLY",
    "CYCLE_COUNTER",
    "QUALITY",
    "FORKLIFT",
    "WAREHOUSE",
    "RCV",
    "SUPERADMIN",
  ],
  "warehouse.boxes.manage": ["WAREHOUSE", "ADMIN", "SUPERADMIN"],
  // ADMIN_READONLY sees every admin screen and download, and can change nothing: it is in no
  // other list of this matrix.
  "admin.view": ["ADMIN", "ADMIN_READONLY", "SUPERADMIN"],
  "stats.view": ["ADMIN", "ADMIN_READONLY", "SUPERADMIN"],
  "config.manage": ["ADMIN", "SUPERADMIN"],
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
  "warehouse.enter": "dar entrada a almacén",
  "load.link": "enlazar cargas",
  "rework.start": "solicitar/autorizar retrabajo",
  "scrap.record": "registrar scrap",
  "hold.resolveToScrap": "resolver un HOLD mandando a scrap",
  "shipment.manage": "crear y cerrar embarques",
  "shipment.load": "subir cargas al camión en el andén",
  "shipment.ship": "marcar un embarque como embarcado",
  "return.register": "registrar devoluciones",
  "return.disposition": "decidir la disposición de devoluciones",
  "pn.correct": "corregir número de parte",
  "load.convert": "convertir piezas a su variante M (M1, M2…) en maquinado",
  "load.trash": "mandar cargas al basurero, reactivarlas o eliminarlas",
  "warehouse.boxes.view": "consultar el almacén FG/WIP",
  "warehouse.boxes.manage": "capturar, editar, reubicar o dar de baja cajas del almacén",
  "admin.view": "ver administración",
  "stats.view": "ver estadísticas",
  "config.manage": "cambiar configuración",
};

/** Sees administration but performs no action (screens hide every form; the server refuses). */
export function isReadOnlyRole(role: Role): boolean {
  return role === "ADMIN_READONLY";
}

/** ADMIN's administrative authority (any load, campaigns, administrative interventions). */
export function hasAdminAuthority(role: Role): boolean {
  return role === "ADMIN" || role === "SUPERADMIN";
}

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
