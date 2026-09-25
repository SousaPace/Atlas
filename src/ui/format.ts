const PLANT_TZ = "America/Mexico_City";

/** Plant wall-clock formatting (es-MX). Server and client render the same text. */
export function formatDateTime(iso: string | Date, timeZone = PLANT_TZ): string {
  return new Intl.DateTimeFormat("es-MX", {
    timeZone,
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(new Date(iso));
}

export function formatTime(iso: string | Date, timeZone = PLANT_TZ): string {
  return new Intl.DateTimeFormat("es-MX", {
    timeZone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(new Date(iso));
}

export function formatQty(n: number): string {
  return new Intl.NumberFormat("es-MX").format(n);
}
