/**
 * Day summary of the warehouse TV (BR-56, 2026-12-17): how the day's shipments are going, from the
 * real shipment states only (DRAFT / SHIPPED / CANCELLED) and their dock scans (BR-52). Pure.
 *
 * Universe ("Programados"): shipments with a dock whose window starts on the plant day (America/
 * Mexico_City, BR-50) and that are not cancelled. Each one is in exactly one of:
 * - "Pendientes": DRAFT with a box still to scan onto the truck, or with no box planned yet.
 * - "Carga completa": DRAFT with every planned box scanned, not confirmed as shipped yet.
 * - "Despachados": SHIPPED (confirmed with the sheet printed, BR-52).
 * Drafts of earlier days still open are not part of the day: they are counted apart
 * ("carriedOver") and stay on the active table. Drafts without dock/window are not on any dock.
 */

export type DaySummary = {
  scheduled: number;
  pending: number;
  loadComplete: number;
  shipped: number;
  /** Open drafts whose window was on an earlier day (they keep showing on the table). */
  carriedOver: number;
};

type Row = {
  status: string;
  windowStart: Date;
  items: { loadedAt: Date | string | null }[];
};

/** Every planned box scanned onto the truck (a shipment with no box is not complete). */
export function isLoadComplete(items: { loadedAt: Date | string | null }[]): boolean {
  return items.length > 0 && items.every((i) => i.loadedAt !== null);
}

export function summarizeDay(rows: Row[], day: { start: Date; end: Date }): DaySummary {
  const s: DaySummary = { scheduled: 0, pending: 0, loadComplete: 0, shipped: 0, carriedOver: 0 };
  for (const r of rows) {
    if (r.status === "CANCELLED") continue;
    const today = r.windowStart >= day.start && r.windowStart < day.end;
    if (!today) {
      if (r.status === "DRAFT" && r.windowStart < day.start) s.carriedOver++;
      continue;
    }
    s.scheduled++;
    if (r.status === "SHIPPED") s.shipped++;
    else if (isLoadComplete(r.items)) s.loadComplete++;
    else s.pending++;
  }
  return s;
}
