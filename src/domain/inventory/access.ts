import { DomainError } from "../errors";
import type { Role } from "../states";
import { hasAdminAuthority } from "../permissions";

/**
 * Physical inventory campaigns (Phase 6). Functions are TEMPORARY assignments inside one
 * campaign location, independent of the user's global role. Only ADMIN manages campaigns.
 */
export const CAMPAIGN_STATUSES = ["DRAFT", "COUNTING", "RECONCILING", "CLOSED"] as const;
export type CampaignStatus = (typeof CAMPAIGN_STATUSES)[number];

export const INVENTORY_FUNCTIONS = [
  "COUNTER",
  "AUDITOR",
  "VALIDATOR",
  "RUNNER",
  "TAG_COLLECTOR",
  "COORDINATOR",
] as const;
export type InventoryFunction = (typeof INVENTORY_FUNCTIONS)[number];

export const FUNCTION_LABELS: Record<InventoryFunction, string> = {
  COUNTER: "Contador",
  AUDITOR: "Auditor",
  VALIDATOR: "Validador",
  RUNNER: "Corredor",
  TAG_COLLECTOR: "Recolección de marbetes",
  COORDINATOR: "Coordinación",
};

export const STATUS_LABELS: Record<CampaignStatus, string> = {
  DRAFT: "Preparación",
  COUNTING: "Conteo abierto",
  RECONCILING: "Conciliación",
  CLOSED: "Cerrada",
};

export type Assignment = {
  campaignLocationId: string;
  userId: string;
  function: InventoryFunction;
};

/** What one user may do in one campaign location. */
export type LocationAccess = {
  isCounter: boolean;
  /** Counted here (assigned as COUNTER or has any capture): cannot audit/validate this location. */
  participatedAsCounter: boolean;
  canCount: boolean;
  canSeeSystem: boolean;
  canResolve: boolean;
  canValidate: boolean;
};

export function locationAccess(input: {
  role: Role;
  userId: string;
  status: CampaignStatus;
  campaignLocationId: string;
  assignments: Assignment[];
  hasCapturesHere: boolean;
}): LocationAccess {
  const mine = input.assignments.filter(
    (a) => a.userId === input.userId && a.campaignLocationId === input.campaignLocationId,
  );
  const has = (f: InventoryFunction) => mine.some((a) => a.function === f);
  const isCounter = has("COUNTER");
  const participatedAsCounter = isCounter || input.hasCapturesHere;
  const reviewer = !participatedAsCounter;
  const acts = input.role !== "ADMIN_READONLY"; // read-only: never counts, resolves or validates
  return {
    isCounter,
    participatedAsCounter,
    canCount: acts && isCounter && input.status === "COUNTING",
    // The counter NEVER sees system quantities for a location they counted.
    canSeeSystem:
      reviewer &&
      (hasAdminAuthority(input.role) ||
        input.role === "ADMIN_READONLY" ||
        has("AUDITOR") ||
        has("VALIDATOR")),
    canResolve: acts && reviewer && has("AUDITOR") && input.status === "RECONCILING",
    canValidate: acts && reviewer && has("VALIDATOR") && input.status === "RECONCILING",
  };
}

export function assertCampaignAdmin(role: Role) {
  if (!hasAdminAuthority(role)) {
    throw new DomainError(
      "FORBIDDEN",
      "Solo Administrador crea, abre y cierra campañas de inventario.",
    );
  }
}

/**
 * Forward-only lifecycle with readiness checks:
 * DRAFT → COUNTING: every location has at least one COUNTER.
 * COUNTING → RECONCILING: every location has an AUDITOR and a VALIDATOR who did not count there.
 * RECONCILING → CLOSED: every location validated.
 */
export function assertTransition(input: {
  from: CampaignStatus;
  to: CampaignStatus;
  locations: {
    campaignLocationId: string;
    code: string;
    validated: boolean;
    counterIds: string[];
  }[];
  assignments: Assignment[];
}) {
  const order = CAMPAIGN_STATUSES;
  if (order.indexOf(input.to) !== order.indexOf(input.from) + 1) {
    throw new DomainError(
      "INVALID_STATE",
      `No se puede pasar de ${STATUS_LABELS[input.from]} a ${STATUS_LABELS[input.to]}.`,
    );
  }
  if (input.locations.length === 0) {
    throw new DomainError("INVALID_STATE", "La campaña no tiene localizaciones.");
  }
  const at = (id: string, f: InventoryFunction) =>
    input.assignments
      .filter((a) => a.campaignLocationId === id && a.function === f)
      .map((a) => a.userId);
  const missing: string[] = [];
  for (const l of input.locations) {
    if (input.to === "COUNTING" && at(l.campaignLocationId, "COUNTER").length === 0)
      missing.push(`${l.code}: falta Contador`);
    if (input.to === "RECONCILING") {
      const counters = new Set([...at(l.campaignLocationId, "COUNTER"), ...l.counterIds]);
      if (!at(l.campaignLocationId, "AUDITOR").some((u) => !counters.has(u)))
        missing.push(`${l.code}: falta Auditor (que no haya contado ahí)`);
      if (!at(l.campaignLocationId, "VALIDATOR").some((u) => !counters.has(u)))
        missing.push(`${l.code}: falta Validador (que no haya contado ahí)`);
    }
    if (input.to === "CLOSED" && !l.validated) missing.push(`${l.code}: sin validar`);
  }
  if (missing.length) {
    throw new DomainError(
      "INVALID_STATE",
      `No se puede avanzar la campaña: ${missing.join("; ")}.`,
    );
  }
}
