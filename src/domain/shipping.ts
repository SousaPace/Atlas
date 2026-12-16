import { DomainError } from "./errors";
import { plantDateOf, zonedTimeToUtc } from "./shifts";

/**
 * BR-50 (2026-12-15, decisión del dueño): shipments are captured in Atlas with a dock (andén) and
 * an attention window ("ventana de atención", e.g. 10:00–11:00). The window start is the
 * shipment's time. The plant has 5 docks (the fifth added 2026-12-16, owner's decision).
 */
export const SHIPPING_DOCKS = 5; // 2026-12-16 (owner): a fifth dock

export type ShipmentSchedule = { dock: number; windowStart: Date; windowEnd: Date };

const HM = /^([01]\d|2[0-3]):([0-5]\d)$/;
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * Plant date + wall-clock times → the schedule's instants. The window must end after it starts,
 * on the same plant day.
 */
export function buildSchedule(
  input: { dock: number; date: string; start: string; end: string },
  timeZone: string,
): ShipmentSchedule {
  if (!Number.isInteger(input.dock) || input.dock < 1 || input.dock > SHIPPING_DOCKS) {
    throw new DomainError("INVALID_INPUT", `El andén debe ser del 1 al ${SHIPPING_DOCKS}.`);
  }
  const d = DATE.exec(input.date);
  const s = HM.exec(input.start);
  const e = HM.exec(input.end);
  if (!d || !s || !e) {
    throw new DomainError("INVALID_INPUT", "Captura la fecha y la ventana de atención (HH:MM).");
  }
  const [y, m, day] = [Number(d[1]), Number(d[2]), Number(d[3])];
  const windowStart = zonedTimeToUtc(y, m, day, Number(s[1]), Number(s[2]), timeZone);
  const windowEnd = zonedTimeToUtc(y, m, day, Number(e[1]), Number(e[2]), timeZone);
  if (plantDateOf(windowStart, timeZone) !== input.date) {
    throw new DomainError("INVALID_INPUT", "La fecha no existe.");
  }
  if (windowEnd <= windowStart) {
    throw new DomainError("INVALID_INPUT", "La ventana debe terminar después de empezar.");
  }
  return { dock: input.dock, windowStart, windowEnd };
}

/** Where `now` is relative to a window: before it, inside it, or past its end. */
export type WindowPhase = "UPCOMING" | "OPEN" | "LATE";

export function windowPhase(now: Date, windowStart: Date, windowEnd: Date): WindowPhase {
  if (now < windowStart) return "UPCOMING";
  if (now <= windowEnd) return "OPEN";
  return "LATE";
}

/** Plant wall-clock "HH:MM" of an instant. */
function plantHm(instant: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(instant);
}

/** The inverse of `buildSchedule`: what the capture form shows for a stored schedule. */
export function scheduleParts(
  s: { dock: number | null; windowStart: Date | null; windowEnd: Date | null },
  timeZone: string,
): { dock: number; date: string; start: string; end: string } | null {
  if (s.dock === null || !s.windowStart || !s.windowEnd) return null;
  return {
    dock: s.dock,
    date: plantDateOf(s.windowStart, timeZone),
    start: plantHm(s.windowStart, timeZone),
    end: plantHm(s.windowEnd, timeZone),
  };
}

/**
 * BR-52: which of a dock's shipments of the day the dock works on now: the first draft (by
 * window) that still has a load to put on the truck, or has none planned yet. When every draft
 * is fully loaded, the last of them (it shows "complete" until it is confirmed). Shipped and
 * cancelled ones are never current.
 */
export function currentDockShipment<
  T extends { status: string; windowStart: Date; items: { loadedAt: Date | null }[] },
>(shipments: T[]): T | null {
  const drafts = shipments
    .filter((s) => s.status === "DRAFT")
    .sort((a, b) => a.windowStart.getTime() - b.windowStart.getTime());
  return (
    drafts.find((s) => s.items.length === 0 || s.items.some((i) => i.loadedAt === null)) ??
    drafts.at(-1) ??
    null
  );
}

/** [start, end) instants of the plant day that contains `now`. */
export function plantDayBounds(
  now: Date,
  timeZone: string,
): { date: string; start: Date; end: Date } {
  const date = plantDateOf(now, timeZone);
  const [y, m, d] = date.split("-").map(Number);
  const next = new Date(Date.UTC(y, m - 1, d + 1));
  return {
    date,
    start: zonedTimeToUtc(y, m, d, 0, 0, timeZone),
    end: zonedTimeToUtc(
      next.getUTCFullYear(),
      next.getUTCMonth() + 1,
      next.getUTCDate(),
      0,
      0,
      timeZone,
    ),
  };
}

/**
 * BR-52 (2026-12-15, decisión del dueño): a shipment leaves (SHIPPED) only when every planned
 * load (= box: one ticket is one box) was scanned onto the truck at the dock AND the
 * confirmation sheet was printed after that. Adding or removing a load voids the print.
 */
export function shipmentReadiness(
  items: { loadedAt: Date | string | null }[],
  confirmationPrintedAt: Date | string | null,
): {
  loaded: number;
  total: number;
  canPrint: boolean;
  canShip: boolean;
  /** Why it cannot leave yet, for the operator; null when it can. */
  blocker: string | null;
} {
  const total = items.length;
  const loaded = items.filter((i) => i.loadedAt !== null).length;
  const allLoaded = total > 0 && loaded === total;
  const blocker =
    total === 0
      ? "El embarque no tiene cargas planeadas."
      : !allLoaded
        ? `Faltan ${total - loaded} de ${total} cargas por escanear en el andén.`
        : !confirmationPrintedAt
          ? "Falta imprimir la hoja de confirmación."
          : null;
  return { loaded, total, canPrint: allLoaded, canShip: blocker === null, blocker };
}

/**
 * What a shipment carries, by shop order + part number: how many boxes (one load = one box)
 * and pieces, and how many of those boxes are already on the truck. For forklift drivers to
 * prepare it at a glance.
 */
export function contentBySoPn(
  items: {
    shopOrder: string;
    partNumber: string;
    quantity: number;
    loadedAt: Date | string | null;
  }[],
): { shopOrder: string; partNumber: string; boxes: number; pieces: number; loaded: number }[] {
  const groups = new Map<
    string,
    { shopOrder: string; partNumber: string; boxes: number; pieces: number; loaded: number }
  >();
  for (const i of items) {
    const key = `${i.shopOrder}\u0000${i.partNumber}`;
    const g = groups.get(key) ?? {
      shopOrder: i.shopOrder,
      partNumber: i.partNumber,
      boxes: 0,
      pieces: 0,
      loaded: 0,
    };
    g.boxes += 1;
    g.pieces += i.quantity;
    if (i.loadedAt !== null) g.loaded += 1;
    groups.set(key, g);
  }
  return [...groups.values()].sort(
    (a, b) => a.shopOrder.localeCompare(b.shopOrder) || a.partNumber.localeCompare(b.partNumber),
  );
}

/** Interval of a dock already taken. */
type Busy = { start: number; end: number };

const FIVE_MIN = 5 * 60_000;

/**
 * BR-53 (2026-12-15, decisión del dueño): late shipments of one dock. A draft whose window
 * already ended, with nothing scanned onto the truck yet, is moved by Atlas to the first gap of
 * the SAME dock, from now on, that lasts at least as long as its window; if there is none before
 * the end of the plant day, it goes to the end of the dock's queue (right after the last
 * shipment). Late ones are placed in their original order. Shipments being loaded or not late
 * keep their window. Returns only the shipments that move. Starts are rounded up to 5 minutes.
 */
export function rescheduleLate(
  now: Date,
  dayEnd: Date,
  shipments: { id: string; windowStart: Date; windowEnd: Date; loading: boolean }[],
): { id: string; windowStart: Date; windowEnd: Date }[] {
  const t0 = Math.ceil(now.getTime() / FIVE_MIN) * FIVE_MIN;
  const late = (s: (typeof shipments)[number]) => s.windowEnd.getTime() < now.getTime();
  const busy: Busy[] = [];
  for (const s of shipments) {
    if (!late(s)) busy.push({ start: s.windowStart.getTime(), end: s.windowEnd.getTime() });
    // a late one being loaded holds the dock from now for its duration
    else if (s.loading)
      busy.push({ start: t0, end: t0 + s.windowEnd.getTime() - s.windowStart.getTime() });
  }
  const movable = shipments
    .filter((s) => late(s) && !s.loading)
    .sort((a, b) => a.windowStart.getTime() - b.windowStart.getTime());
  const moves: { id: string; windowStart: Date; windowEnd: Date }[] = [];
  for (const s of movable) {
    const d = s.windowEnd.getTime() - s.windowStart.getTime();
    const sorted = busy.filter((b) => b.end > t0).sort((a, b) => a.start - b.start);
    const fits = (t: number) => sorted.every((b) => t + d <= b.start || t >= b.end);
    const candidates = [
      t0,
      ...sorted.map((b) => Math.max(t0, Math.ceil(b.end / FIVE_MIN) * FIVE_MIN)),
    ]
      .filter((t, i, a) => a.indexOf(t) === i)
      .sort((a, b) => a - b);
    let start = candidates.find((t) => fits(t) && t + d <= dayEnd.getTime());
    if (start === undefined) {
      // the queue: right after the dock's last shipment
      const last = Math.max(t0, ...sorted.map((b) => b.end));
      start = Math.ceil(last / FIVE_MIN) * FIVE_MIN;
    }
    busy.push({ start, end: start + d });
    moves.push({ id: s.id, windowStart: new Date(start), windowEnd: new Date(start + d) });
  }
  return moves;
}
