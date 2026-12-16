import type { LoadDetail } from "@/application/queries/admin";
import { minutesBetween } from "./format";

/**
 * Read model of the admin load sheet's route ("Ruta congelada y sellos"): one node per frozen
 * route step plus the BR-54 "Entrada a almacén" step right before SHIP (or last, without SHIP) —
 * the same sequence as the detail table. Presentation only: every value comes from getLoadDetail.
 */
export type RouteNodeStatus = "PENDING" | "IN_PROCESS" | "COMPLETED" | "SKIPPED";

export type SealInfo = { by: string | null; at: string; quantity?: number | null };

export type RouteNode = {
  key: string;
  /** PROCESS (route step), ENTRY (warehouse entry), SHIP (42SH000, fulfilled at the dock). */
  type: "PROCESS" | "ENTRY" | "SHIP";
  /** Step kind of the frozen route (REWORK = appended by a rework). */
  rework: boolean;
  /** 1-based place in the displayed sequence. */
  index: number;
  /** Position in the frozen route (null for the warehouse entry). */
  position: number | null;
  code: string;
  name: string;
  status: RouteNodeStatus;
  current: boolean;
  arrivedAt: string | null;
  completedAt: string | null;
  /** Minutes from arrival to completion (or to `now` while in process). */
  elapsedMinutes: number | null;
  elapsedRunning: boolean;
  targetMinutes: number | null;
  overTarget: boolean;
  cycle: (SealInfo & { quantity: number }) | null;
  /** BR-55 location confirmation, with who confirmed it when the history says so. */
  location: { at: string; by: string | null; source: string } | null;
  /** Historical quality seal only (BR-55: Quality no longer takes part). */
  quality: SealInfo | null;
  /** ENTRY: Warehouse confirmation. SHIP: dock scan. */
  confirmation: { by: string; at: string; detail: string } | null;
};

export type RouteFocus =
  | "PROCESS" // a route step is current
  | "WAREHOUSE_ENTRY" // route finished, Warehouse has to confirm the entry
  | "IN_WAREHOUSE"
  | "SHIPPED"
  | "NONE"; // closed / empty / trashed without a current step

export type RouteModel = {
  nodes: RouteNode[];
  /** Node the load is at (null when it is nowhere on the route). */
  focusKey: string | null;
  focus: RouteFocus;
  /** Productive progress: route steps only (no warehouse entry, no SHIP), skipped excluded. */
  progress: { done: number; total: number; skipped: number; percent: number };
};

/** A clock skew never shows as a negative duration (it is shown as missing instead). */
const nonNegative = (m: number | null) => (m !== null && m < 0 ? null : m);

type Detail = Pick<LoadDetail, "steps" | "stages" | "states" | "timeline" | "createdBy">;

export function buildRouteModel(d: Detail, now: Date): RouteModel {
  const confirmedBy = new Map<string, string>();
  const relocatedTo = new Map<string, string>();
  const movedTo = new Map<string, string>();
  for (const e of d.timeline) {
    const p = (e.payload ?? {}) as { stepId?: string; toStepId?: string | null };
    if (e.type === "LOCATION_CONFIRMED" && p.stepId) confirmedBy.set(p.stepId, e.actor);
    if (e.type === "LOAD_RELOCATED" && p.toStepId) relocatedTo.set(p.toStepId, e.actor);
    if (e.type === "PROCESS_MOVED" && p.toStepId) movedTo.set(p.toStepId, e.actor);
  }

  const nodes: RouteNode[] = [];
  const entry = d.stages.warehouseEntry;
  const pushEntry = () => {
    const running = entry.status === "IN_PROCESS";
    const end = entry.at ?? (running ? now.toISOString() : null);
    nodes.push({
      key: "entry",
      type: "ENTRY",
      rework: false,
      index: nodes.length + 1,
      position: null,
      code: "ALM",
      name: "Entrada a almacén",
      status: entry.status,
      current: running,
      arrivedAt: entry.arrivedAt,
      completedAt: entry.at,
      elapsedMinutes: nonNegative(minutesBetween(entry.arrivedAt, end)),
      elapsedRunning: running,
      targetMinutes: null,
      overTarget: false,
      cycle: null,
      location: null,
      quality: null,
      confirmation:
        entry.by && entry.at
          ? { by: entry.by, at: entry.at, detail: "Almacén confirmó que llegó (FG)" }
          : null,
    });
  };

  // BR-54: "Entrada a almacén" goes right before SHIP (or last, without SHIP). After a rework the
  // old SHIP is skipped and a new one appended: the entry goes before the SHIP still ahead.
  const ships = d.steps.flatMap((x, i) => (x.isShip ? [i] : []));
  const entryAt = ships.find((i) => d.steps[i].status !== "SKIPPED") ?? ships[0] ?? -1;
  d.steps.forEach((s, i) => {
    if (i === entryAt) pushEntry();
    const status = s.status as RouteNodeStatus;
    if (s.isShip) {
      const scan = status === "COMPLETED" ? d.stages.shipScan : null;
      nodes.push({
        key: `p${s.position}`,
        type: "SHIP",
        rework: s.kind === "REWORK",
        index: nodes.length + 1,
        position: s.position,
        code: s.processCode,
        name: s.processName,
        status,
        current: false,
        arrivedAt: null,
        completedAt: scan?.at ?? null,
        elapsedMinutes: null,
        elapsedRunning: false,
        targetMinutes: null,
        overTarget: false,
        cycle: null,
        location: null,
        quality: null,
        confirmation: scan
          ? {
              by: scan.by,
              at: scan.at,
              detail: `Embarque ${scan.shipmentNumber}${scan.dock ? ` · andén ${scan.dock}` : ""}`,
            }
          : null,
      });
      return;
    }
    const running = status === "IN_PROCESS" && !s.completedAt;
    const mins = nonNegative(
      minutesBetween(s.arrivedAt, s.completedAt ?? (running ? now.toISOString() : null)),
    );
    const cycle = s.seals.filter((x) => x.type === "CYCLE").at(-1) ?? null;
    const quality = s.seals.filter((x) => x.type === "QUALITY").at(-1) ?? null;
    const locBy = confirmedBy.get(s.id) ?? relocatedTo.get(s.id) ?? movedTo.get(s.id) ?? null;
    nodes.push({
      key: `p${s.position}`,
      type: "PROCESS",
      rework: s.kind === "REWORK",
      index: nodes.length + 1,
      position: s.position,
      code: s.processCode,
      name: s.processName,
      status,
      current: s.isCurrent,
      arrivedAt: s.arrivedAt,
      completedAt: s.completedAt,
      elapsedMinutes: mins,
      elapsedRunning: running,
      targetMinutes: s.targetMinutes,
      overTarget: mins !== null && s.targetMinutes !== null && mins > s.targetMinutes,
      cycle: cycle ? { by: cycle.by, at: cycle.at, quantity: cycle.quantity ?? 0 } : null,
      location: s.locationConfirmedAt
        ? {
            at: s.locationConfirmedAt,
            by: locBy ?? (i === 0 ? d.createdBy : null),
            source: confirmedBy.has(s.id)
              ? "Cycle Counter"
              : relocatedTo.has(s.id)
                ? "Acomodo de administración"
                : movedTo.has(s.id)
                  ? "Al moverla a este proceso"
                  : i === 0
                    ? "Al crear la carga"
                    : "Registrada",
          }
        : null,
      quality: quality ? { by: quality.by, at: quality.at } : null,
      confirmation: null,
    });
  });
  if (entryAt < 0) pushEntry();

  const inv = d.states.inventory;
  const shipNode = nodes.find((n) => n.type === "SHIP" && n.status === "COMPLETED");
  let focus: RouteFocus = "NONE";
  let focusKey: string | null = null;
  const cur = nodes.find((n) => n.type === "PROCESS" && n.current);
  if (cur) {
    focus = "PROCESS";
    focusKey = cur.key;
  } else if (inv === "PRE_WAREHOUSE") {
    focus = "WAREHOUSE_ENTRY";
    focusKey = "entry";
  } else if (inv === "OUT" || d.states.shipment === "SHIPPED") {
    focus = "SHIPPED";
    focusKey = shipNode?.key ?? "entry";
  } else if (inv === "WAREHOUSE") {
    focus = "IN_WAREHOUSE";
    focusKey = "entry";
  }

  const productive = nodes.filter((n) => n.type === "PROCESS");
  const skipped = productive.filter((n) => n.status === "SKIPPED").length;
  const total = productive.length - skipped;
  const done = productive.filter((n) => n.status === "COMPLETED").length;
  return {
    nodes,
    focusKey,
    focus,
    progress: { done, total, skipped, percent: total ? Math.round((done / total) * 100) : 0 },
  };
}

/** How each node is labelled, by how many route processes there are (never a zigzag). */
export type LabelMode = "name" | "code" | "number";
export function labelMode(count: number): LabelMode {
  if (count <= 5) return "name";
  if (count <= 8) return "code";
  return "number";
}

/** Previous / next relative to the focus, by status — not by assuming a straight sequence. */
export function neighbours(model: RouteModel): { prev: RouteNode | null; next: RouteNode | null } {
  const { nodes, focusKey } = model;
  const at = focusKey ? nodes.findIndex((n) => n.key === focusKey) : -1;
  if (at < 0) {
    const last = nodes.filter((n) => n.status === "COMPLETED").at(-1) ?? null;
    return { prev: last, next: null };
  }
  const prev =
    nodes
      .slice(0, at)
      .filter((n) => n.status === "COMPLETED")
      .at(-1) ?? null;
  const next = nodes.slice(at + 1).find((n) => n.status === "PENDING") ?? null;
  return { prev, next };
}
