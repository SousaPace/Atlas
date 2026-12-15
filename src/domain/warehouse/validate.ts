/**
 * Checks a box typed at capture or edit before it is saved (same rules Argos applied).
 * Required: WIP / FG, rack or area of the plan, and a side of it. Everything else may be left
 * empty when it is not known; the box is then INCOMPLETE (box.ts missingFields). What IS typed
 * must be valid: a WIP step of the part's current Atlas route (free text when the part has no
 * route), a position 1…30 with room left, dates not in the future. Pure: client-safe, so the form
 * shows the same messages the server returns.
 */
import type { BoxData } from "./box";
import { BOXES_PER_POSITION, RACK_POSITIONS, isArea, placeExists, sidesOf } from "./places";

/** As typed in the form (strings), plus how many identical boxes. */
export type BoxInput = {
  kind: string;
  partNumber: string;
  /** WIP: sequence of the route step (or the step typed by hand when the part has no route). */
  wipStep: string;
  rack: string;
  side: string;
  position: string;
  pieces: string;
  addedOn: string;
  shopOrder: string;
  shopOrderDate: string;
  /** 1–100 at capture; always 1 on edit. */
  copies: number;
};

export type RouteStepRef = { sequence: number; processCode: string };

const DATE = /^\d{4}-\d{2}-\d{2}$/;
export const MAX_COPIES = 100;
export const MAX_PIECES = 100_000;

/**
 * Every shop order of the plant reads 424####/1 (2026-11-04): only the 4 middle digits change, so
 * that is all that is typed; the full number is what is saved.
 */
export const SHOP_ORDER = { prefix: "424", suffix: "/1", digits: 4 } as const;

/** "1234" (or a full "4241234/1") → "4241234/1"; null = empty; "invalid" = anything else. */
export function shopOrderFrom(typed: string): string | null | "invalid" {
  const t = typed.trim();
  if (!t) return null;
  const digits = /^\d{4}$/.exec(t)?.[0] ?? /^424(\d{4})\/1$/.exec(t)?.[1];
  return digits ? `${SHOP_ORDER.prefix}${digits}${SHOP_ORDER.suffix}` : "invalid";
}

export function validateBox(
  input: BoxInput,
  ctx: {
    /** Steps of the part's current route; [] or undefined = no route (step is free text). */
    routeSteps: RouteStepRef[] | undefined;
    /** Plant date "YYYY-MM-DD". */
    today: string;
    /** Boxes already at that rack / side / position (not counting the box being edited). */
    occupied: number;
  },
): { value: BoxData & { copies: number } } | { errors: string[] } {
  const errors: string[] = [];
  const kind = input.kind === "WIP" || input.kind === "FG" ? input.kind : null;
  if (!kind) errors.push("Elige si es WIP o FG.");
  const partNumber = input.partNumber.trim() || null;

  let wipStepCode: string | null = null;
  let wipStepSeq: number | null = null;
  const typedStep = input.wipStep.trim();
  if (kind === "WIP" && typedStep) {
    const steps = ctx.routeSteps ?? [];
    if (steps.length) {
      const step = steps.find((s) => String(s.sequence) === typedStep);
      if (!step) errors.push("Ese paso no está en la ruta de la pieza.");
      else [wipStepCode, wipStepSeq] = [step.processCode, step.sequence];
    } else wipStepCode = typedStep;
  }

  const rack = input.rack.trim();
  const area = isArea(rack);
  if (!sidesOf(rack).length) errors.push("Elige el rack o el área.");
  else if (!placeExists(rack, input.side)) errors.push(`Elige el lado del rack ${rack}.`);

  let position: number | null = null;
  // AD areas have no numbered positions
  if (input.position.trim() && !area) {
    position = Number(input.position);
    if (!(Number.isInteger(position) && position >= 1 && position <= RACK_POSITIONS))
      errors.push(`La posición va de 1 a ${RACK_POSITIONS}.`);
  }

  let pieces: number | null = null;
  if (input.pieces.trim()) {
    pieces = Number(input.pieces);
    if (!(Number.isInteger(pieces) && pieces >= 1 && pieces <= MAX_PIECES))
      errors.push("Piezas por caja: un número entero mayor que 0.");
  }

  const dates: Record<"addedOn" | "shopOrderDate", string | null> = {
    addedOn: null,
    shopOrderDate: null,
  };
  for (const [key, label] of [
    ["addedOn", "La fecha en que se añadió"],
    ["shopOrderDate", "La fecha de la shop order"],
  ] as const) {
    const v = input[key].trim();
    if (!v) continue;
    if (!DATE.test(v) || Number.isNaN(Date.parse(v))) errors.push(`${label} no es válida.`);
    else if (v > ctx.today) errors.push(`${label} no puede ser futura.`);
    else dates[key] = v;
  }
  if (dates.addedOn && dates.shopOrderDate && dates.shopOrderDate > dates.addedOn)
    errors.push("La shop order no puede ser posterior a la fecha en que se añadió la caja.");

  const shopOrder = shopOrderFrom(input.shopOrder);
  if (shopOrder === "invalid")
    errors.push(
      `La shop order lleva ${SHOP_ORDER.digits} dígitos: ${SHOP_ORDER.prefix}____${SHOP_ORDER.suffix}.`,
    );

  const copies = Math.trunc(input.copies);
  if (!(copies >= 1 && copies <= MAX_COPIES)) errors.push(`Cajas iguales: de 1 a ${MAX_COPIES}.`);
  else if (position !== null && ctx.occupied + copies > BOXES_PER_POSITION) {
    const free = Math.max(0, BOXES_PER_POSITION - ctx.occupied);
    errors.push(
      `En ${input.side}${position} caben ${BOXES_PER_POSITION} cajas: ya hay ${ctx.occupied}, ${
        free ? `solo cabe${free > 1 ? "n" : ""} ${free} más` : "está llena"
      }.`,
    );
  }

  if (errors.length) return { errors };
  return {
    value: {
      kind: kind!,
      partNumber,
      wipStepCode,
      wipStepSeq,
      rack,
      side: input.side,
      position,
      pieces,
      addedOn: dates.addedOn,
      shopOrder: shopOrder as string | null,
      shopOrderDate: dates.shopOrderDate,
      copies,
    },
  };
}
