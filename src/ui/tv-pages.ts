/**
 * Fixed-row pagination of the warehouse TV (BR-56, 2026-12-17). Rows never change height with the
 * amount of data: when a list does not fit its section, it is split into pages that rotate inside
 * that section only. Pure, so it is unit-tested (tv-pages.test.ts).
 */

/** Rows that fit a section body of `height` px with rows of `rowPx` px (at least 1). */
export function rowsThatFit(height: number, rowPx: number): number {
  if (!(rowPx > 0)) return 1;
  return Math.max(1, Math.floor((height + 0.5) / rowPx));
}

/** Plain list → pages of `perPage` items (always at least one page, maybe empty). */
export function chunk<T>(items: T[], perPage: number): T[][] {
  const n = Math.max(1, Math.floor(perPage));
  if (!items.length) return [[]];
  const pages: T[][] = [];
  for (let i = 0; i < items.length; i += n) pages.push(items.slice(i, i + n));
  return pages;
}

export type GroupInput<G, I> = {
  group: G;
  items: I[];
  /** Rows the group's identification needs, even with fewer items (dock, customer, window…). */
  minRows: number;
  /** Rows after its last item (e.g. "Siguiente en andén…"), shown with the group's last part. */
  footerRows: number;
};

export type Segment<G, I> = {
  group: G;
  items: I[];
  /** Index of the first item of this part within the group. */
  from: number;
  first: boolean;
  last: boolean;
  /** Rows this part takes on its page. */
  rows: number;
};

/**
 * Groups (shipments) of items (boxes) → pages. Every item appears exactly once, in order; a group
 * that does not fit what is left of a page starts on the next one when it fits a whole page, and is
 * split otherwise — each part repeats the group's identification (the caller renders it).
 */
export function paginateGroups<G, I>(
  groups: GroupInput<G, I>[],
  rowsPerPage: number,
): Segment<G, I>[][] {
  const need = (n: number, minRows: number, footer: number) => Math.max(n, minRows) + footer;
  const cap = Math.max(Math.floor(rowsPerPage), ...groups.map((g) => g.minRows + g.footerRows), 1);
  const pages: Segment<G, I>[][] = [[]];
  let used = 0;
  const newPage = () => {
    pages.push([]);
    used = 0;
  };
  for (const g of groups) {
    let from = 0;
    const total = g.items.length;
    // Whole group on a fresh page when it fits one and not what is left of this page.
    if (used > 0 && need(total, g.minRows, g.footerRows) > cap - used) {
      if (need(total, g.minRows, g.footerRows) <= cap || cap - used < g.minRows) newPage();
    }
    for (;;) {
      const rest = total - from;
      const space = cap - used;
      if (need(rest, g.minRows, g.footerRows) <= space) {
        const rows = need(rest, g.minRows, g.footerRows);
        pages.at(-1)!.push({
          group: g.group,
          items: g.items.slice(from),
          from,
          first: from === 0,
          last: true,
          rows,
        });
        used += rows;
        break;
      }
      if (space < g.minRows) {
        newPage();
        continue;
      }
      // Split: as many items as fit, keeping at least one for the part that carries the footer.
      const take = Math.min(space, rest - 1);
      if (take < 1) {
        newPage();
        continue;
      }
      const rows = Math.max(take, g.minRows);
      pages.at(-1)!.push({
        group: g.group,
        items: g.items.slice(from, from + take),
        from,
        first: from === 0,
        last: false,
        rows,
      });
      used += rows;
      from += take;
      newPage();
    }
  }
  if (pages.length > 1 && pages.at(-1)!.length === 0) pages.pop();
  return pages;
}

/**
 * Incoming loads (próximas llegadas) in display order: ready to enter first, then at their last
 * process; inside each, grouped by part number (the part number with more boxes first), loads by
 * code. The first row of each part-number run carries how many boxes that run has.
 */
export function orderIncoming<T extends { loadCode: string; partNumber: string; stage: string }>(
  loads: T[],
): (T & { runBoxes: number | null })[] {
  const out: (T & { runBoxes: number | null })[] = [];
  for (const stage of ["READY", "LAST_STEP"]) {
    const mine = loads.filter((l) => l.stage === stage);
    const byPn = new Map<string, T[]>();
    for (const l of mine) byPn.set(l.partNumber, [...(byPn.get(l.partNumber) ?? []), l]);
    const runs = [...byPn.entries()].sort(
      (a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]),
    );
    for (const [, run] of runs) {
      run.sort((a, b) => a.loadCode.localeCompare(b.loadCode));
      run.forEach((l, i) => out.push({ ...l, runBoxes: i === 0 ? run.length : null }));
    }
  }
  return out;
}
