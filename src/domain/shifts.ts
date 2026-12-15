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

/** Default agreed on 2026-09-25; editable in OLYMPUS (via the Atlas admin API). */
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

/** Plant civil date ("YYYY-MM-DD") of an instant. */
export function plantDateOf(instant: Date, timeZone: string): string {
  const p = localParts(instant, timeZone);
  return `${p.year}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`;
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

// ─── schedule versions (BR-41) ───

/** A schedule in force from a plant date ("YYYY-MM-DD") until the next version. */
export type ScheduleVersion = { effectiveFrom: string; schedule: ShiftSchedule };
/** Versions sorted by effectiveFrom ascending; never empty. */
export type ScheduleHistory = ScheduleVersion[];
/** A single schedule (always in force) or its full history. */
export type ScheduleSource = ShiftSchedule | ScheduleHistory;

const FOREVER = "1970-01-01";

function toHistory(source: ScheduleSource): ScheduleHistory {
  if (Array.isArray(source)) {
    if (!source.length) throw new Error("A schedule history needs at least one version");
    return [...source].sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom));
  }
  return [{ effectiveFrom: FOREVER, schedule: source }];
}

/** Schedule in force on a plant date: the latest version effective on or before it. */
export function scheduleOn(source: ScheduleSource, date: string): ShiftSchedule {
  const history = toHistory(source);
  let found = history[0].schedule;
  for (const v of history) if (v.effectiveFrom <= date) found = v.schedule;
  return found;
}

/** Plant time zone (the latest version's; changing it is exceptional). */
export function plantTimeZone(source: ScheduleSource): string {
  const history = toHistory(source);
  return history[history.length - 1].schedule.timeZone;
}

/** Concrete shift occurrences whose start date is within [-1, +8] days around `now`. */
export function shiftInstancesAround(now: Date, source: ScheduleSource): ShiftInstance[] {
  return shiftInstancesOfDays(now, -1, 8, source);
}

/** Shift occurrences that overlap [from, to). Used to filter history by shift name. */
export function shiftInstancesBetween(
  from: Date,
  to: Date,
  source: ScheduleSource,
): ShiftInstance[] {
  const days = Math.ceil((to.getTime() - from.getTime()) / 86_400_000) + 1;
  return shiftInstancesOfDays(from, -1, days, source).filter((s) => s.start < to && s.end > from);
}

/** Each plant day uses the schedule version in force ON THAT DAY, so history never moves. */
function shiftInstancesOfDays(
  anchor: Date,
  fromOffset: number,
  toOffset: number,
  source: ScheduleSource,
): ShiftInstance[] {
  const history = toHistory(source);
  const p = localParts(anchor, plantTimeZone(history));
  const out: ShiftInstance[] = [];
  for (let offset = fromOffset; offset <= toOffset; offset++) {
    const civil = new Date(Date.UTC(p.year, p.month - 1, p.day + offset));
    const y = civil.getUTCFullYear();
    const m = civil.getUTCMonth() + 1;
    const d = civil.getUTCDate();
    const schedule = scheduleOn(history, civil.toISOString().slice(0, 10));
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

/** Plant dates that have at least one shift (targets of a DAY only apply there). */
export function isWorkingDay(source: ScheduleSource, date: string): boolean {
  const [y, m, d] = date.split("-").map(Number);
  const wd = isoWeekday(y, m, d);
  return scheduleOn(source, date).shifts.some((s) => s.weekday === wd);
}

/** Every shift name used by any version (for filters over long periods). */
export function shiftNames(source: ScheduleSource): string[] {
  return [...new Set(toHistory(source).flatMap((v) => v.schedule.shifts.map((s) => s.name)))];
}

export function currentShift(now: Date, source: ScheduleSource): ShiftInstance | null {
  return shiftInstancesAround(now, source).find((s) => s.start <= now && now < s.end) ?? null;
}

/**
 * When a session started at `now` must expire: the end of the current shift or, when
 * logging in outside any shift, the next shift boundary (so it never spans a shift change).
 */
export function sessionExpiry(now: Date, source: ScheduleSource): Date {
  const shifts = shiftInstancesAround(now, source);
  const current = shifts.find((s) => s.start <= now && now < s.end);
  if (current) return current.end;
  const boundaries = shifts
    .flatMap((s) => [s.start, s.end])
    .filter((b) => b > now)
    .sort((a, b) => a.getTime() - b.getTime());
  // With no shifts configured at all, fall back to 8 hours.
  return boundaries[0] ?? new Date(now.getTime() + 8 * 3600_000);
}

/**
 * Problems of a shift list (empty = valid): bad times, zero-length shifts, duplicated names on a
 * day, or overlapping shifts (a login would not know which shift it belongs to).
 */
export function shiftDefProblems(shifts: ShiftDef[]): string[] {
  const problems: string[] = [];
  const WEEK = 7 * 1440;
  const spans: { name: string; weekday: number; from: number; to: number }[] = [];
  for (const s of shifts) {
    let start: [number, number], end: [number, number];
    try {
      start = parseHm(s.start);
      end = parseHm(s.end);
    } catch {
      problems.push(`Hora inválida en ${s.name}.`);
      continue;
    }
    const a = start[0] * 60 + start[1];
    const b = end[0] * 60 + end[1];
    if (a === b) problems.push(`${s.name}: inicio y fin no pueden ser iguales.`);
    const from = (s.weekday - 1) * 1440 + a;
    spans.push({ name: s.name, weekday: s.weekday, from, to: from + ((b - a + 1440) % 1440) });
  }
  const DAYS = ["lunes", "martes", "miércoles", "jueves", "viernes", "sábado", "domingo"];
  for (let i = 0; i < spans.length; i++) {
    for (let j = i + 1; j < spans.length; j++) {
      const x = spans[i];
      const y = spans[j];
      if (x.weekday === y.weekday && x.name === y.name)
        problems.push(`${x.name} aparece dos veces el ${DAYS[x.weekday - 1]}.`);
      // Compare on a circular week (Sunday night runs into Monday).
      const overlap = [-WEEK, 0, WEEK].some((k) => x.from < y.to + k && y.from + k < x.to);
      if (overlap)
        problems.push(
          `${x.name} (${DAYS[x.weekday - 1]}) se traslapa con ${y.name} (${DAYS[y.weekday - 1]}).`,
        );
    }
  }
  return [...new Set(problems)];
}
