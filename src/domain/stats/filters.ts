import { zonedTimeToUtc } from "../shifts";
import { cleanScannedText } from "../ids";

/**
 * Statistics filters (Fase 7). They live in the URL so a view can be shared and reloaded, and
 * the page only queries when the user presses "Aplicar filtros" (a plain GET form).
 *
 * Dates are plant civil dates ("YYYY-MM-DD" in the plant time zone); ranges are inclusive in
 * the UI and become a half-open instant interval [from, to) for queries.
 */

export const STATS_TABS = [
  "produccion",
  "inventario",
  "perdidas",
  "procesos",
  "calidad",
  "embarques",
  "inventario-fisico",
  "usuarios",
] as const;
export type StatsTab = (typeof STATS_TABS)[number];

export const TAB_LABELS: Record<StatsTab, string> = {
  produccion: "Producción",
  inventario: "Inventario",
  perdidas: "Pérdidas",
  procesos: "Procesos",
  calidad: "Calidad",
  embarques: "Embarques",
  "inventario-fisico": "Inventario físico",
  usuarios: "Usuarios",
};

export const DATE_PRESETS = ["hoy", "7d", "mes", "mes-anterior", "rango"] as const;
export type DatePreset = (typeof DATE_PRESETS)[number];

export const PRESET_LABELS: Record<DatePreset, string> = {
  hoy: "Hoy",
  "7d": "7 días",
  mes: "Este mes",
  "mes-anterior": "Mes anterior",
  rango: "Rango personalizado",
};

export const GRAINS = ["dia", "semana", "mes"] as const;
export type Grain = (typeof GRAINS)[number];

export const GRAIN_LABELS: Record<Grain, string> = { dia: "Día", semana: "Semana", mes: "Mes" };

/** Longest custom range accepted (keeps the heavier queries bounded). */
export const MAX_RANGE_DAYS = 366;
/** Daily buckets beyond this many days are unreadable; the grain falls back to weeks. */
const MAX_DAILY_BUCKETS = 92;

export type StatsFilters = {
  preset: DatePreset;
  /** Inclusive plant dates. */
  fromDate: string;
  toDate: string;
  pn: string | null;
  process: string | null;
  shift: string | null;
  location: string | null;
  user: string | null;
  grain: Grain;
  tab: StatsTab;
  /** Why a requested value was replaced (shown to the user, never silent). */
  notices: string[];
};

type Raw = Record<string, string | string[] | undefined>;

const one = (raw: Raw, key: string): string | null => {
  const v = raw[key];
  const s = (Array.isArray(v) ? v[0] : v)?.trim();
  return s ? s : null;
};

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function isValidDate(s: string): boolean {
  if (!DATE_RE.test(s)) return false;
  const [y, m, d] = s.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

// ─── civil-date arithmetic (UTC dates used as plain calendar values) ───

function toUtc(s: string): Date {
  const [y, m, d] = s.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}
function fromUtc(d: Date): string {
  return d.toISOString().slice(0, 10);
}
export function addDays(s: string, n: number): string {
  const d = toUtc(s);
  d.setUTCDate(d.getUTCDate() + n);
  return fromUtc(d);
}
export function daysBetween(a: string, b: string): number {
  return Math.round((toUtc(b).getTime() - toUtc(a).getTime()) / 86_400_000);
}
function monthStart(s: string): string {
  return `${s.slice(0, 7)}-01`;
}
function addMonths(s: string, n: number): string {
  const d = toUtc(monthStart(s));
  d.setUTCMonth(d.getUTCMonth() + n);
  return fromUtc(d);
}
/** Monday of the ISO week containing `s`. */
function weekStart(s: string): string {
  const wd = toUtc(s).getUTCDay(); // 0 = Sunday
  return addDays(s, -((wd + 6) % 7));
}

export function parseStatsFilters(raw: Raw, today: string): StatsFilters {
  const notices: string[] = [];
  const presetRaw = one(raw, "r");
  let preset: DatePreset = (DATE_PRESETS as readonly string[]).includes(presetRaw ?? "")
    ? (presetRaw as DatePreset)
    : "mes";

  let fromDate: string;
  let toDate: string;
  switch (preset) {
    case "hoy":
      fromDate = toDate = today;
      break;
    case "7d":
      fromDate = addDays(today, -6);
      toDate = today;
      break;
    case "mes-anterior":
      fromDate = addMonths(today, -1);
      toDate = addDays(monthStart(today), -1);
      break;
    case "rango": {
      const a = one(raw, "desde");
      const b = one(raw, "hasta");
      if (!a || !b || !isValidDate(a) || !isValidDate(b)) {
        notices.push("Rango personalizado incompleto o inválido: se muestra Este mes.");
        preset = "mes";
        fromDate = monthStart(today);
        toDate = addDays(addMonths(today, 1), -1);
        break;
      }
      [fromDate, toDate] = a <= b ? [a, b] : [b, a];
      if (daysBetween(fromDate, toDate) + 1 > MAX_RANGE_DAYS) {
        fromDate = addDays(toDate, -(MAX_RANGE_DAYS - 1));
        notices.push(`El rango máximo es de ${MAX_RANGE_DAYS} días: se recortó el inicio.`);
      }
      break;
    }
    case "mes":
    default:
      fromDate = monthStart(today);
      toDate = addDays(addMonths(today, 1), -1);
  }

  const span = daysBetween(fromDate, toDate) + 1;
  const grainRaw = one(raw, "g");
  let grain: Grain = (GRAINS as readonly string[]).includes(grainRaw ?? "")
    ? (grainRaw as Grain)
    : span > MAX_DAILY_BUCKETS
      ? "semana"
      : "dia";
  if (grain === "dia" && span > MAX_DAILY_BUCKETS) {
    grain = "semana";
    notices.push(`Más de ${MAX_DAILY_BUCKETS} días: se agrupa por semana.`);
  }

  const tabRaw = one(raw, "tab");
  const tab: StatsTab = (STATS_TABS as readonly string[]).includes(tabRaw ?? "")
    ? (tabRaw as StatsTab)
    : "produccion";

  return {
    preset,
    fromDate,
    toDate,
    pn: (() => {
      const v = one(raw, "pn");
      return v ? cleanScannedText(v).toUpperCase() || null : null;
    })(),
    process: one(raw, "proc"),
    shift: one(raw, "turno"),
    location: one(raw, "loc"),
    user: one(raw, "usr"),
    grain,
    tab,
    notices,
  };
}

/** Half-open instant interval [from, to) covering the inclusive plant dates. */
export function periodBounds(f: Pick<StatsFilters, "fromDate" | "toDate">, timeZone: string) {
  const at = (s: string) => {
    const [y, m, d] = s.split("-").map(Number);
    return zonedTimeToUtc(y, m, d, 0, 0, timeZone);
  };
  return { from: at(f.fromDate), to: at(addDays(f.toDate, 1)) };
}

export type Bucket = {
  key: string;
  label: string;
  /** Inclusive plant dates, clipped to the selected range. */
  fromDate: string;
  toDate: string;
  /** True when the bucket is cut by the range (a partial week/month). */
  partial: boolean;
};

const MONTHS = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];
const dayLabel = (s: string) => `${Number(s.slice(8))} ${MONTHS[Number(s.slice(5, 7)) - 1]}`;

export function bucketKeyOf(date: string, grain: Grain): string {
  return grain === "dia" ? date : grain === "semana" ? weekStart(date) : monthStart(date);
}

/** Consecutive time buckets covering the range (every bucket present, even when empty). */
export function buckets(fromDate: string, toDate: string, grain: Grain): Bucket[] {
  const out: Bucket[] = [];
  let key = bucketKeyOf(fromDate, grain);
  while (key <= toDate) {
    const next =
      grain === "dia" ? addDays(key, 1) : grain === "semana" ? addDays(key, 7) : addMonths(key, 1);
    const start = key < fromDate ? fromDate : key;
    const endFull = addDays(next, -1);
    const end = endFull > toDate ? toDate : endFull;
    out.push({
      key,
      label:
        grain === "dia"
          ? dayLabel(key)
          : grain === "semana"
            ? `Sem ${dayLabel(key)}`
            : `${MONTHS[Number(key.slice(5, 7)) - 1]} ${key.slice(0, 4)}`,
      fromDate: start,
      toDate: end,
      partial: start !== key || end !== endFull,
    });
    key = next;
  }
  return out;
}

/** Query string for links that keep the current filters (tabs, "Limpiar" keeps nothing). */
export function filtersToQuery(f: StatsFilters, overrides: Partial<Record<string, string>> = {}) {
  const q = new URLSearchParams();
  q.set("r", f.preset);
  if (f.preset === "rango") {
    q.set("desde", f.fromDate);
    q.set("hasta", f.toDate);
  }
  if (f.pn) q.set("pn", f.pn);
  if (f.process) q.set("proc", f.process);
  if (f.shift) q.set("turno", f.shift);
  if (f.location) q.set("loc", f.location);
  if (f.user) q.set("usr", f.user);
  q.set("g", f.grain);
  q.set("tab", f.tab);
  for (const [k, v] of Object.entries(overrides)) if (v !== undefined) q.set(k, v);
  return q.toString();
}
