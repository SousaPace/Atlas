/**
 * State axes of a load. Mirrors the PostgreSQL enums (kept in sync by a type test in
 * infrastructure), but the domain never imports Prisma.
 */
export const ROLES = [
  "ADMIN",
  "ADMIN_READONLY",
  "CYCLE_COUNTER",
  "QUALITY",
  "FORKLIFT",
  "WAREHOUSE",
  "RCV",
  "PLANNER", // Argos machine planner (2026-11-30). BUSINESS RULE REQUIRED: no Atlas action yet
  "SUPERADMIN", // every Argos action (2026-12-01). BUSINESS RULE REQUIRED: no Atlas action yet
  "VISOR", // read-only Argos viewer (2026-12-17): no Atlas permission at all
] as const;
export type Role = (typeof ROLES)[number];
/**
 * Roles that can be given to users. RCV and QUALITY stay in ROLES only so legacy users and
 * history keep working (BR-44: RCV is done on paper; BR-55, 2026-12-16: Quality is no longer part
 * of the process and its users were deactivated).
 */
export const ASSIGNABLE_ROLES = ROLES.filter((r) => r !== "RCV" && r !== "QUALITY");

export const WORKFLOW_STATES = [
  "IN_PROCESS",
  "WAITING",
  "ROUTE_COMPLETED",
  "CLOSED",
  "DEPLETED", // quantity reached 0 (BR-23): terminal, kept for traceability
] as const;
export type WorkflowState = (typeof WORKFLOW_STATES)[number];

export const QUALITY_STATES = ["OK", "HOLD", "REWORK", "SCRAP"] as const;
export type QualityState = (typeof QUALITY_STATES)[number];

export const INVENTORY_STATES = ["PRODUCTION", "PRE_WAREHOUSE", "WAREHOUSE", "OUT"] as const;
export type InventoryState = (typeof INVENTORY_STATES)[number];

export const SHIPMENT_STATES = ["NOT_SHIPPED", "PARTIALLY_SHIPPED", "SHIPPED"] as const;
export type ShipmentState = (typeof SHIPMENT_STATES)[number];

export const STEP_KINDS = ["NORMAL", "REWORK"] as const;
export type StepKind = (typeof STEP_KINDS)[number];

export const STEP_STATUSES = ["PENDING", "IN_PROCESS", "COMPLETED", "SKIPPED"] as const;
export type StepStatus = (typeof STEP_STATUSES)[number];

export const SEAL_TYPES = ["CYCLE", "QUALITY"] as const;
export type SealType = (typeof SEAL_TYPES)[number];

export const ROLE_LABELS: Record<Role, string> = {
  ADMIN: "Administrador",
  ADMIN_READONLY: "Administrador (solo lectura)",
  CYCLE_COUNTER: "Cycle Counter",
  QUALITY: "Calidad (retirado)",
  FORKLIFT: "Montacargas",
  WAREHOUSE: "Almacén",
  RCV: "RCV (legado)",
  PLANNER: "Planeador",
  SUPERADMIN: "Superadmin",
  VISOR: "Consulta",
};
