/**
 * Shift schedule (BR-01): a session lasts until the end of the shift in which it started
 * and is closed automatically at the shift change.
 *
 * Times are plant wall-clock times in `timeZone`. A shift whose end is <= start crosses
 * midnight into the next day.
 */

export type ShiftDef = {
  /** ISO weekday of the shift START: 1 = Monday … 7 = Sunday */
  weekday: number;
  name: string;
  start: string; // "HH:MM"
  end: string; // "HH:MM"
};

export type ShiftSchedule = { timeZone: string; shifts: ShiftDef[] };

const WEEKDAY_SHIFTS = (weekday: number): ShiftDef[] => [
  { weekday, name: "Turno 1", start: "07:30", end: "15:30" },
  { weekday, name: "Turno 2", start: "15:30", end: "23:30" },
  { weekday, name: "Turno 3", start: "23:30", end: "07:30" },
];

/** Default agreed on 2026-09-25; editable in /configuracion. */
export const DEFAULT_SHIFT_SCHEDULE: ShiftSchedule = {
  timeZone: "America/Mexico_City",
  shifts: [
    ...[1, 2, 3, 4, 5].flatMap(WEEKDAY_SHIFTS), // Mon–Fri (Friday T3 ends Saturday 07:30)
    { weekday: 6, name: "Turno 1", start: "07:30", end: "15:30" },
    { weekday: 6, name: "Turno 2", start: "15:30", end: "22:00" }, // Saturday ends 22:00
    // Sunday: no shifts. Monday resumes 07:30.
  ],
};

export type ShiftInstance = { name: string; start: Date; end: Date };

// ─── time-zone helpers (Intl only, DST-safe) ───

type LocalParts = {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
};

function localParts(instant: Date, timeZone: string): LocalParts {
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
  const p = Object.fromEntries(fmt.formatToParts(instant).map((x) => [x.type, x.value]));
  return {
    year: Number(p.year),
    month: Number(p.month),
    day: Number(p.day),
    hour: Number(p.hour),
    minute: Number(p.minute),
    second: Number(p.second),
  };
}

function offsetMs(instant: Date, timeZone: string): number {
  const p = localParts(instant, timeZone);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return asUtc - Math.floor(instant.getTime() / 1000) * 1000;
}

/** Converts a plant wall-clock time to an instant. */
export function zonedTimeToUtc(
  y: number,
  m: number,
  d: number,
  hh: number,
  mm: number,
  timeZone: string,
): Date {
  const guess = Date.UTC(y, m - 1, d, hh, mm);
  let result = guess - offsetMs(new Date(guess), timeZone);
  // Second pass handles DST transitions between guess and result.
  result = guess - offsetMs(new Date(result), timeZone);
  return new Date(result);
}

function parseHm(v: string): [number, number] {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(v);
  if (!m) throw new Error(`Invalid time "${v}" (expected HH:MM)`);
  return [Number(m[1]), Number(m[2])];
}

/** ISO weekday (1=Mon..7=Sun) of a civil date. */
function isoWeekday(y: number, m: number, d: number): number {
  const wd = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return wd === 0 ? 7 : wd;
}

/** Concrete shift occurrences whose start date is within [-1, +8] days around `now`. */
export function shiftInstancesAround(now: Date, schedule: ShiftSchedule): ShiftInstance[] {
  const p = localParts(now, schedule.timeZone);
  const out: ShiftInstance[] = [];
  for (let offset = -1; offset <= 8; offset++) {
    const civil = new Date(Date.UTC(p.year, p.month - 1, p.day + offset));
    const y = civil.getUTCFullYear();
    const m = civil.getUTCMonth() + 1;
    const d = civil.getUTCDate();
    const wd = isoWeekday(y, m, d);
    for (const s of schedule.shifts.filter((x) => x.weekday === wd)) {
      const [sh, sm] = parseHm(s.start);
      const [eh, em] = parseHm(s.end);
      const crosses = eh * 60 + em <= sh * 60 + sm;
      const start = zonedTimeToUtc(y, m, d, sh, sm, schedule.timeZone);
      const endCivil = new Date(Date.UTC(y, m - 1, d + (crosses ? 1 : 0)));
      const end = zonedTimeToUtc(
        endCivil.getUTCFullYear(),
        endCivil.getUTCMonth() + 1,
        endCivil.getUTCDate(),
        eh,
        em,
        schedule.timeZone,
      );
      out.push({ name: s.name, start, end });
    }
  }
  return out.sort((a, b) => a.start.getTime() - b.start.getTime());
}

export function currentShift(now: Date, schedule: ShiftSchedule): ShiftInstance | null {
  return shiftInstancesAround(now, schedule).find((s) => s.start <= now && now < s.end) ?? null;
}

/**
 * When a session started at `now` must expire: the end of the current shift or, when
 * logging in outside any shift, the next shift boundary (so it never spans a shift change).
 */
export function sessionExpiry(now: Date, schedule: ShiftSchedule): Date {
  const shifts = shiftInstancesAround(now, schedule);
  const current = shifts.find((s) => s.start <= now && now < s.end);
  if (current) return current.end;
  const boundaries = shifts
    .flatMap((s) => [s.start, s.end])
    .filter((b) => b > now)
    .sort((a, b) => a.getTime() - b.getTime());
  // With no shifts configured at all, fall back to 8 hours.
  return boundaries[0] ?? new Date(now.getTime() + 8 * 3600_000);
}
