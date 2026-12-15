/**
 * FG / WIP warehouse places and zones (docs/WAREHOUSE.md). Taken over from Argos on 2026-12-11
 * with the plant's rules unchanged:
 * - A whole ROW of the official plan is one rack ("A/B"), each letter one side (2026-11-04).
 * - 30 numbered positions per side, 6 boxes per position → 180 boxes per side (2026-11-04).
 * - Sides A–E hold WIP, F–M finished goods; AD areas per the plant's legend (2026-11-17).
 * - AD areas have no sides (their only "side" is their own name), no positions and NO defined
 *   capacity yet (BUSINESS RULE REQUIRED: capacity stays null, never invented).
 * Pure: client-safe.
 */

export type BoxKind = "WIP" | "FG";
export const BOX_KINDS: readonly BoxKind[] = ["WIP", "FG"];

export type ZoneId =
  | "RACK_WIP"
  | "RACK_FG"
  | "AREA21_FG"
  | "AREA22_RECIBO"
  | "AREA22_FG"
  | "AREA22_EMBARQUE"
  | "AREA23_FG_WIP"
  | "AREA24_PENDIENTE";

export type Zone = {
  id: ZoneId;
  /** As the plant's legend reads. */
  label: string;
  /** Kinds meant for it: another kind there is only WARNED about, never blocked (plant rule). */
  accepts: readonly BoxKind[];
};

const BOTH: readonly BoxKind[] = ["WIP", "FG"];
export const ZONES: Record<ZoneId, Zone> = {
  RACK_WIP: { id: "RACK_WIP", label: "Racks · WIP", accepts: ["WIP"] },
  RACK_FG: { id: "RACK_FG", label: "Racks · FG", accepts: ["FG"] },
  AREA21_FG: { id: "AREA21_FG", label: "Área 21 · FG", accepts: ["FG"] },
  AREA22_RECIBO: {
    id: "AREA22_RECIBO",
    label: "Área 22 · Recibo para ingresar FG y WIP",
    accepts: BOTH,
  },
  AREA22_FG: { id: "AREA22_FG", label: "Área 22 · FG", accepts: ["FG"] },
  AREA22_EMBARQUE: {
    id: "AREA22_EMBARQUE",
    label: "Área 22 · Preparación de embarque",
    accepts: BOTH,
  },
  AREA23_FG_WIP: { id: "AREA23_FG_WIP", label: "Área 23 · FG y WIP", accepts: BOTH },
  AREA24_PENDIENTE: {
    id: "AREA24_PENDIENTE",
    label: "Área 24 · Material pendiente de ubicar",
    accepts: BOTH,
  },
};

/** Numbered positions on each side of a rack row (A1 … A30). */
export const RACK_POSITIONS = 30;
/** Boxes that fit in one position. */
export const BOXES_PER_POSITION = 6;
/** One side holds RACK_POSITIONS × BOXES_PER_POSITION = 180 boxes. */
export const SIDE_CAPACITY = RACK_POSITIONS * BOXES_PER_POSITION;

/** The lettered rack rows of the official plan, in plan order. */
export const RACKS: readonly { name: string; sides: readonly string[] }[] = [
  "A/B",
  "C/D",
  "E/F",
  "G/H",
  "I/J",
  "K/L",
  "M",
].map((name) => ({ name, sides: name.split("/") }));

/**
 * AD areas. "AD22" without sub-area is how Argos captured its 414 boxes: it has NO zone until the
 * plant says which of the three uses each box is in (BUSINESS RULE REQUIRED). AD20 is part of
 * AD21 (plant, 2026-11-17), so it is not a place of its own.
 */
export const AREAS: readonly string[] = [
  "AD21",
  "AD22",
  "AD22 RECIBO",
  "AD22 FG",
  "AD22 EMBARQUE",
  "AD23",
  "AD24",
];

const AREA_ZONE: Record<string, ZoneId | null> = {
  AD21: "AREA21_FG",
  AD22: null,
  "AD22 RECIBO": "AREA22_RECIBO",
  "AD22 FG": "AREA22_FG",
  "AD22 EMBARQUE": "AREA22_EMBARQUE",
  AD23: "AREA23_FG_WIP",
  AD24: "AREA24_PENDIENTE",
};

/** Lettered sides A–E are WIP, F–M finished goods. */
const LAST_WIP_SIDE = "E";

export const isArea = (rack: string) => /^AD\d/.test(rack);

/** Rack row or area exists, and the side belongs to it. */
export function placeExists(rack: string, side: string): boolean {
  if (isArea(rack)) return AREAS.includes(rack) && side === rack;
  return RACKS.some((r) => r.name === rack && r.sides.includes(side));
}

/** Sides a rack (or area) offers; [] when it does not exist. */
export function sidesOf(rack: string): readonly string[] {
  if (isArea(rack)) return AREAS.includes(rack) ? [rack] : [];
  return RACKS.find((r) => r.name === rack)?.sides ?? [];
}

/** Zone of a place; null = not known (AD22 without sub-area, or a place outside the plan). */
export function zoneOf(rack: string, side: string): Zone | null {
  if (isArea(rack)) {
    const id = AREA_ZONE[rack];
    return id ? ZONES[id] : null;
  }
  if (!/^[A-Z]$/.test(side)) return null;
  return side <= LAST_WIP_SIDE ? ZONES.RACK_WIP : ZONES.RACK_FG;
}

/** "FG en zona Racks · WIP" when a box sits where its kind does not belong (only a warning). */
export function misplaced(b: { kind: BoxKind; rack: string; side: string }): string | null {
  const z = zoneOf(b.rack, b.side);
  return z && !z.accepts.includes(b.kind) ? `${b.kind} en zona ${z.label}` : null;
}

/** A place as the integration contract (v1) and the screens list it. */
export type WarehouseLocation = {
  rack: string;
  side: string;
  type: "RACK" | "AREA";
  zone: ZoneId | null;
  zoneLabel: string | null;
  accepts: BoxKind[] | null;
  positions: number | null;
  boxesPerPosition: number | null;
  /** null = not defined (no % of occupancy is shown). */
  capacity: number | null;
};

export function warehouseLocations(): WarehouseLocation[] {
  const racks = RACKS.flatMap((r) =>
    r.sides.map((side): WarehouseLocation => {
      const z = zoneOf(r.name, side)!;
      return {
        rack: r.name,
        side,
        type: "RACK",
        zone: z.id,
        zoneLabel: z.label,
        accepts: [...z.accepts],
        positions: RACK_POSITIONS,
        boxesPerPosition: BOXES_PER_POSITION,
        capacity: SIDE_CAPACITY,
      };
    }),
  );
  const areas = AREAS.map((a): WarehouseLocation => {
    const z = zoneOf(a, a);
    return {
      rack: a,
      side: a,
      type: "AREA",
      zone: z?.id ?? null,
      zoneLabel: z?.label ?? null,
      accepts: z ? [...z.accepts] : null,
      positions: null,
      boxesPerPosition: null,
      capacity: null,
    };
  });
  return [...racks, ...areas];
}
