"use client";

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { pageOf, planList, type ListPlan, type RowMetrics, type Density } from "./tv-layout";

/** Screen scale of the TV: 1 at 1920×1080, 2 at 3840×2160 (same as the CSS variable --u). */
export function useTvUnit(): number {
  const [unit, setUnit] = useState(1);
  useEffect(() => {
    const read = () => setUnit(Math.min(window.innerWidth / 1920, window.innerHeight / 1080));
    read();
    window.addEventListener("resize", read);
    return () => window.removeEventListener("resize", read);
  }, []);
  return unit;
}

/** Height of the "Página 1 de 3" line (reference px), reserved only when paginating. */
const PAGER = 30;

/**
 * Shows EVERY item in the space it is given (BR-56): measures itself, picks the most legible
 * layout (tv-layout.planList) and lays the rows out column by column. Pages rotate only when not
 * even the densest layout holds them all — never scroll, never truncate.
 */
export function AdaptiveList<T>({
  items,
  rows,
  keyOf,
  render,
  unitLabel,
  pageMs = 8000,
  onPlan,
}: {
  items: T[];
  rows: Record<Density, RowMetrics>;
  keyOf: (item: T) => string;
  render: (item: T, plan: ListPlan) => ReactNode;
  /** "cajas", "números de parte"…: shown on the pager line. */
  unitLabel: string;
  pageMs?: number;
  onPlan?: (plan: ListPlan) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const unit = useTvUnit();
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  // The page belongs to a page count: when the count changes, it starts again at page 1.
  const [pager, setPager] = useState({ pages: 1, page: 0 });

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => {
      const { width, height } = e.contentRect;
      setSize((s) => (s && s.w === width && s.h === height ? s : { w: width, h: height }));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const plan = useMemo(() => {
    if (!size) return null;
    const full = planList({ count: items.length, width: size.w, height: size.h, unit, rows });
    if (full.pages <= 1) return full;
    // Paginating: keep room for the pager line.
    return planList({
      count: items.length,
      width: size.w,
      height: size.h - PAGER * unit,
      unit,
      rows,
    });
  }, [items.length, size, unit, rows]);

  useEffect(() => {
    if (plan) onPlan?.(plan);
  }, [plan, onPlan]);

  const pages = plan?.pages ?? 1;
  const page = pager.pages === pages ? pager.page : 0;
  useEffect(() => {
    if (pages <= 1) return;
    const t = setInterval(
      () => setPager((s) => ({ pages, page: ((s.pages === pages ? s.page : 0) + 1) % pages })),
      pageMs,
    );
    return () => clearInterval(t);
  }, [pages, pageMs]);

  const visible = plan ? pageOf(items, plan, page) : [];
  const rowH = plan
    ? plan.shape === "line"
      ? rows[plan.density].line
      : rows[plan.density].stacked
    : 0;

  return (
    <div ref={ref} className="relative min-h-0 flex-1 overflow-hidden">
      {plan && (
        <>
          <div
            className="grid gap-x-[calc(var(--u)*12)]"
            style={{
              gridTemplateColumns: `repeat(${plan.columns}, minmax(0, 1fr))`,
              gridTemplateRows: `repeat(${plan.rowsPerColumn}, calc(var(--u) * ${rowH}))`,
              gridAutoFlow: "column",
            }}
          >
            {visible.map((it) => (
              <div key={keyOf(it)} className="min-w-0 py-[calc(var(--u)*2)]">
                {render(it, plan)}
              </div>
            ))}
          </div>
          {plan.pages > 1 && (
            <p
              className="tabular absolute inset-x-0 bottom-0 text-center font-semibold text-ink-2"
              style={{ fontSize: "calc(var(--u) * 17)", lineHeight: `calc(var(--u) * ${PAGER})` }}
            >
              Página {page + 1} de {plan.pages} · {items.length} {unitLabel} en total
            </p>
          )}
        </>
      )}
    </div>
  );
}
