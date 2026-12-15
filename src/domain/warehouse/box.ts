/**
 * A warehouse box's data and what is derived from it (never stored): missing fields and
 * position suggestions. Pure: client-safe.
 */
import { BOXES_PER_POSITION, RACKS, RACK_POSITIONS, isArea, zoneOf, type BoxKind } from "./places";

/** Box fields as captured. Every nullable field null = not known (the box is incomplete). */
export type BoxData = {
  kind: BoxKind;
  partNumber: string | null;
  wipStepCode: string | null;
  wipStepSeq: number | null;
  rack: string;
  side: string;
  position: number | null;
  pieces: number | null;
  /** "YYYY-MM-DD" */
  addedOn: string | null;
  shopOrder: string | null;
  shopOrderDate: string | null;
};

/** Shown for a box whose part number is not known. */
export const UNKNOWN_PART = "(sin número de pieza)";

/**
 * Data left empty at capture: a box with any of these is INCOMPLETE. The labels are the ones the
 * plant already sees in Argos (contract v1). The shop order and its date do not count
 * (2026-11-11: the plant does not require them for now).
 */
export function missingFields(b: BoxData): string[] {
  const out: string[] = [];
  if (!b.partNumber) out.push("número de pieza");
  if (b.kind === "WIP" && !b.wipStepCode) out.push("paso de WIP");
  if (!b.position && !isArea(b.rack)) out.push("posición");
  if (!b.pieces) out.push("piezas por caja");
  if (!b.addedOn) out.push("fecha añadida");
  return out;
}

export type Suggestion = {
  rack: string;
  side: string;
  position: number;
  /** Boxes already there, and how many of them are this part. */
  used: number;
  samePart: number;
};

/**
 * Where to put a box being captured (plant request, 2026-11-17): a numbered rack position of the
 * box's own zone (FG → F–M, WIP → A–E) with room left. First positions already holding the same
 * part (fullest first, so positions get completed), then empty positions in side and number
 * order. Only a suggestion: the capture may go anywhere.
 */
export function suggestPlaces(
  kind: BoxKind,
  partNumber: string | null,
  boxes: Pick<BoxData, "rack" | "side" | "position" | "partNumber">[],
  max = 3,
): Suggestion[] {
  const part = partNumber?.trim().toUpperCase() || null;
  const count = new Map<string, { used: number; samePart: number }>();
  for (const b of boxes) {
    if (!b.position) continue;
    const key = `${b.rack}|${b.side}|${b.position}`;
    const c = count.get(key) ?? { used: 0, samePart: 0 };
    c.used++;
    if (part && b.partNumber?.toUpperCase() === part) c.samePart++;
    count.set(key, c);
  }
  const all: Suggestion[] = [];
  for (const r of RACKS)
    for (const side of r.sides) {
      if (!zoneOf(r.name, side)?.accepts.includes(kind)) continue;
      for (let position = 1; position <= RACK_POSITIONS; position++) {
        const c = count.get(`${r.name}|${side}|${position}`) ?? { used: 0, samePart: 0 };
        if (c.used < BOXES_PER_POSITION) all.push({ rack: r.name, side, position, ...c });
      }
    }
  const withPart = all
    .filter((s) => s.samePart > 0)
    .sort((a, b) => b.used - a.used || a.side.localeCompare(b.side) || a.position - b.position);
  const empty = all
    .filter((s) => s.used === 0)
    .sort((a, b) => a.side.localeCompare(b.side) || a.position - b.position);
  return [...withPart, ...empty].slice(0, max);
}
