/**
 * BR-51 (2026-12-15, decisión del dueño): a WIP box is "lista para acabado" or "lista para
 * maquinado" by the department of the NEXT step of its part's current route, after the step
 * where the box stopped. Departments from the ERP operation catalog: 120 (deburr, sand/file,
 * wash, inspect) = acabado; 100 and 101 (CNC, drill, broach…) = maquinado. Note 42RB (shot
 * blast) is in department 100 in the catalog, so it counts as maquinado.
 */
export type WipReadiness = "ACABADO" | "MAQUINADO" | "OTRO" | "SIN_DATO";

const FINISHING = new Set([120]);
const MACHINING = new Set([100, 101]);

export type RouteStepRef = { sequence: number; processCode: string; department: number | null };

/**
 * The next step after `stoppedAtSeq` and its readiness. SIN_DATO = the box cannot be classified
 * (no route for the part, or no recorded step): a DATA GAP, never guessed.
 */
export function wipReadiness(
  route: RouteStepRef[] | null,
  stoppedAtSeq: number | null,
): { readiness: WipReadiness; next: RouteStepRef | null } {
  if (!route?.length || stoppedAtSeq === null) return { readiness: "SIN_DATO", next: null };
  const next = [...route]
    .sort((a, b) => a.sequence - b.sequence)
    .find((s) => s.sequence > stoppedAtSeq);
  if (!next) return { readiness: "OTRO", next: null };
  if (next.department !== null && FINISHING.has(next.department))
    return { readiness: "ACABADO", next };
  if (next.department !== null && MACHINING.has(next.department))
    return { readiness: "MAQUINADO", next };
  return { readiness: "OTRO", next };
}
