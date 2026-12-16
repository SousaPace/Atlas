/**
 * Adaptive list layout for the warehouse TV (BR-56). Pure: given the space a list has, how many
 * rows it must show and the screen scale, pick the most legible way to show them ALL.
 *
 * Sizes are in reference pixels of a 1920×1080 screen; `unit` converts them to real pixels
 * (1 at 1080p, 2 at 4K). Candidates go from most to least legible — the type size decides:
 * wide (one line, then two lines in narrower columns) → compact → dense; for each one as few
 * columns as needed. The first candidate whose capacity holds every row
 * wins. Only when not even the dense one holds them, the list is paginated (never truncated,
 * never scrolled, never shrunk below the dense size).
 */

export type Density = "wide" | "compact" | "dense";
export type RowShape = "line" | "stacked";

export type RowMetrics = {
  /** Row height (reference px) on one line / on two lines. */
  line: number;
  stacked: number;
  /** Minimum column width (reference px) to fit a row on one line / on two lines. */
  minLine: number;
  minStacked: number;
};

/** Shipment box rows: check · LOAD-000000 · part number · SO · pieces (load code ≥ 18 px). */
export const BOX_ROWS: Record<Density, RowMetrics> = {
  wide: { line: 60, stacked: 88, minLine: 800, minStacked: 360 },
  compact: { line: 44, stacked: 66, minLine: 660, minStacked: 300 },
  dense: { line: 30, stacked: 44, minLine: 540, minStacked: 300 },
};

/** Simple two-field rows (part number · boxes) of the bottom panels. */
export const PART_ROWS: Record<Density, RowMetrics> = {
  wide: { line: 34, stacked: 34, minLine: 290, minStacked: 290 },
  compact: { line: 28, stacked: 28, minLine: 240, minStacked: 240 },
  dense: { line: 24, stacked: 24, minLine: 200, minStacked: 200 },
};

/** Incoming loads: LOAD-000000 · part number · FG · stage (two lines when narrow). */
export const INCOMING_ROWS: Record<Density, RowMetrics> = {
  wide: { line: 36, stacked: 56, minLine: 560, minStacked: 400 },
  compact: { line: 30, stacked: 48, minLine: 480, minStacked: 360 },
  dense: { line: 26, stacked: 42, minLine: 440, minStacked: 330 },
};

export const MAX_COLUMNS = 8;

export type ListPlan = {
  density: Density;
  shape: RowShape;
  columns: number;
  rowsPerColumn: number;
  /** Rows shown at once (all of them unless paginated). */
  pageSize: number;
  pages: number;
};

const DENSITIES: Density[] = ["wide", "compact", "dense"];

export function planList(input: {
  count: number;
  width: number;
  height: number;
  unit: number;
  rows: Record<Density, RowMetrics>;
}): ListPlan {
  const { count, width, height, unit, rows } = input;
  let best: ListPlan | null = null;
  // Bigger type first: each density on one line, then on two lines (more, narrower columns).
  for (const density of DENSITIES) {
    for (const shape of ["line", "stacked"] as RowShape[]) {
      const m = rows[density];
      const rowH = (shape === "line" ? m.line : m.stacked) * unit;
      const minW = (shape === "line" ? m.minLine : m.minStacked) * unit;
      const maxCols = Math.min(MAX_COLUMNS, Math.floor(width / minW));
      if (maxCols < 1) continue;
      const rowsPerColumn = Math.max(1, Math.floor(height / rowH));
      const capacity = rowsPerColumn * maxCols;
      if (count <= capacity) {
        const columns = Math.max(1, Math.min(maxCols, Math.ceil(count / rowsPerColumn)));
        return { density, shape, columns, rowsPerColumn, pageSize: Math.max(count, 1), pages: 1 };
      }
      if (!best || capacity > best.pageSize) {
        best = { density, shape, columns: maxCols, rowsPerColumn, pageSize: capacity, pages: 0 };
      }
    }
  }
  // Last resort: the densest legible layout, paginated.
  if (!best) {
    // Not even one dense stacked column fits the width: one column, one page per row block.
    const rowsPerColumn = Math.max(1, Math.floor(height / (rows.dense.stacked * unit)));
    best = {
      density: "dense",
      shape: "stacked",
      columns: 1,
      rowsPerColumn,
      pageSize: rowsPerColumn,
      pages: 0,
    };
  }
  return { ...best, pages: Math.ceil(count / best.pageSize) };
}

/** Rows of page `page` (0-based) when paginated; all rows otherwise. */
export function pageOf<T>(items: T[], plan: ListPlan, page: number): T[] {
  if (plan.pages <= 1) return items;
  const p = ((page % plan.pages) + plan.pages) % plan.pages;
  return items.slice(p * plan.pageSize, (p + 1) * plan.pageSize);
}
