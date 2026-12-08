"use client";

import { useState } from "react";

/**
 * Small, dependency-free SVG charts for the statistics screens.
 * Rules (dataviz): one y-axis, thin marks (bars ≤ 24px, 4px rounded data end, 2px lines),
 * hairline grid, legend for 2+ series, text in ink tokens (never the series color), a hover /
 * keyboard tooltip per bucket, and the same numbers always available in a table next to it.
 */

export type Series = { id: string; label: string; slot: 1 | 2 | 3; values: number[] };
export type Category = { key: string; label: string; partial?: boolean };

const COLOR = {
  1: "var(--color-series-1)",
  2: "var(--color-series-2)",
  3: "var(--color-series-3)",
};

// The figure is capped at 1360 px wide, so a chart is never taller than ~380 px (1360 × H / W).
const W = 1000;
const H = 280;
const M = { top: 12, right: 12, bottom: 30, left: 56 };
const PW = W - M.left - M.right;
const PH = H - M.top - M.bottom;

function niceMax(v: number): number {
  if (v <= 0) return 1;
  const exp = 10 ** Math.floor(Math.log10(v));
  const f = v / exp;
  const nice = f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10;
  return nice * exp;
}

/** Bar path with a 4px rounded data end (top) and a square baseline. */
function barPath(x: number, y: number, w: number, h: number): string {
  const r = Math.min(4, w / 2, h);
  return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`;
}

export function TimeChart({
  categories,
  series,
  mode,
  reference,
  unit,
  valueFormat = "number",
  ariaLabel,
  maxValue,
}: {
  categories: Category[];
  series: Series[];
  mode: "columns" | "stacked" | "lines";
  /** A target drawn as a thin ink step line on the same axis (e.g. "Meta"). */
  reference?: { label: string; values: (number | null)[] };
  unit: string;
  /** Serializable (this is a Client Component): how values and ticks are written. */
  valueFormat?: "number" | "percent";
  ariaLabel: string;
  /** Fixed axis maximum (e.g. 100 for percentages). */
  maxValue?: number;
}) {
  const [active, setActive] = useState<number | null>(null);
  const number = new Intl.NumberFormat("es-MX");
  const format = (v: number) =>
    valueFormat === "percent" ? `${number.format(v)} %` : number.format(v);
  const n = categories.length;
  const totals = categories.map((_, i) => series.reduce((a, s) => a + (s.values[i] ?? 0), 0));
  const peak = Math.max(
    0,
    ...(mode === "stacked" ? totals : series.flatMap((s) => s.values)),
    ...(reference?.values.filter((v): v is number => v !== null) ?? []),
  );
  const max = maxValue ?? niceMax(peak);
  const y = (v: number) => M.top + PH - (v / max) * PH;
  const band = PW / Math.max(n, 1);
  const cx = (i: number) => M.left + band * i + band / 2;
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => f * max);
  const labelEvery = Math.max(1, Math.ceil(n / 12));
  const empty = peak === 0;

  const groupW = Math.min(
    band - 6,
    mode === "columns" ? 24 * series.length + 2 * (series.length - 1) : 24,
  );
  const barW = mode === "columns" ? (groupW - 2 * (series.length - 1)) / series.length : groupW;

  return (
    <figure className="relative m-0 mx-auto max-w-[1360px]">
      {series.length > 1 || reference ? (
        <figcaption className="mb-1 flex flex-wrap gap-3 px-1 text-xs text-ink-2">
          {series.map((s) => (
            <span key={s.id} className="inline-flex items-center gap-1">
              {mode === "lines" ? (
                <span className="inline-block h-0.5 w-4" style={{ background: COLOR[s.slot] }} />
              ) : (
                <span
                  className="inline-block size-3 rounded-sm"
                  style={{ background: COLOR[s.slot] }}
                />
              )}
              {s.label}
            </span>
          ))}
          {reference && (
            <span className="inline-flex items-center gap-1">
              <span className="inline-block w-4 border-t-[1.5px] border-dashed border-chart-goal" />
              {reference.label}
            </span>
          )}
        </figcaption>
      ) : null}
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="h-auto w-full"
        role="img"
        aria-label={ariaLabel}
        onPointerLeave={() => setActive(null)}
      >
        {ticks.map((t) => (
          <g key={t}>
            <line
              x1={M.left}
              x2={W - M.right}
              y1={y(t)}
              y2={y(t)}
              stroke="var(--color-grid)"
              strokeWidth={1}
            />
            <text
              x={M.left - 6}
              y={y(t) + 4}
              textAnchor="end"
              fontSize={11}
              fill="var(--color-ink-3)"
            >
              {format(Math.round(t * 100) / 100)}
            </text>
          </g>
        ))}
        <line
          x1={M.left}
          x2={W - M.right}
          y1={y(0)}
          y2={y(0)}
          stroke="var(--color-ink-3)"
          strokeWidth={1}
        />
        {categories.map((c, i) =>
          i % labelEvery === 0 ? (
            <text
              key={c.key}
              x={cx(i)}
              y={H - 10}
              textAnchor="middle"
              fontSize={11}
              fill="var(--color-ink-2)"
            >
              {c.label}
              {c.partial ? "*" : ""}
            </text>
          ) : null,
        )}

        {active !== null && (
          <rect
            x={M.left + band * active}
            y={M.top}
            width={band}
            height={PH}
            fill="var(--color-canvas)"
          />
        )}

        {mode !== "lines" &&
          categories.map((c, i) => {
            if (mode === "stacked") {
              let acc = 0;
              return series.map((s) => {
                const v = s.values[i] ?? 0;
                if (v <= 0) return null;
                const top = y(acc + v);
                const h = y(acc) - top - (acc > 0 ? 2 : 0); // 2px surface gap between segments
                acc += v;
                return h > 0 ? (
                  <path
                    key={`${c.key}-${s.id}`}
                    d={barPath(cx(i) - barW / 2, top, barW, h)}
                    fill={COLOR[s.slot]}
                  />
                ) : null;
              });
            }
            return series.map((s, k) => {
              const v = s.values[i] ?? 0;
              if (v <= 0) return null;
              const x = cx(i) - groupW / 2 + k * (barW + 2);
              return (
                <path
                  key={`${c.key}-${s.id}`}
                  d={barPath(x, y(v), barW, y(0) - y(v))}
                  fill={COLOR[s.slot]}
                />
              );
            });
          })}

        {mode === "lines" &&
          series.map((s) => (
            <g key={s.id}>
              <polyline
                points={s.values.map((v, i) => `${cx(i)},${y(v)}`).join(" ")}
                fill="none"
                stroke={COLOR[s.slot]}
                strokeWidth={2}
                strokeLinejoin="round"
                strokeLinecap="round"
              />
              {n > 0 && (
                <circle
                  cx={cx(n - 1)}
                  cy={y(s.values[n - 1] ?? 0)}
                  r={4}
                  fill={COLOR[s.slot]}
                  stroke="var(--color-panel)"
                  strokeWidth={2}
                />
              )}
            </g>
          ))}
        {mode === "lines" && active !== null && (
          <line
            x1={cx(active)}
            x2={cx(active)}
            y1={M.top}
            y2={M.top + PH}
            stroke="var(--color-ink-3)"
            strokeWidth={1}
          />
        )}

        {reference &&
          reference.values.map((v, i) =>
            v === null ? null : (
              <line
                key={categories[i].key}
                x1={M.left + band * i + 2}
                x2={M.left + band * (i + 1) - 2}
                y1={y(v)}
                y2={y(v)}
                stroke="var(--color-chart-goal)"
                strokeWidth={1.5}
                strokeDasharray="5 3"
              />
            ),
          )}

        {empty && (
          <text
            x={M.left + PW / 2}
            y={M.top + PH / 2}
            textAnchor="middle"
            fontSize={13}
            fill="var(--color-ink-3)"
          >
            Sin datos en el periodo
          </text>
        )}

        {/* Hit targets: the whole band, bigger than any mark; focusable for keyboard users. */}
        {categories.map((c, i) => (
          <rect
            key={c.key}
            x={M.left + band * i}
            y={M.top}
            width={band}
            height={PH}
            fill="transparent"
            tabIndex={0}
            aria-label={`${c.label}: ${series.map((s) => `${s.label} ${format(s.values[i] ?? 0)}${valueFormat === "percent" ? "" : ` ${unit}`}`).join(", ")}`}
            onPointerEnter={() => setActive(i)}
            onFocus={() => setActive(i)}
            onBlur={() => setActive(null)}
            className="outline-none"
          />
        ))}
      </svg>
      {active !== null && (
        <div
          className="pointer-events-none absolute top-6 z-10 min-w-40 rounded-control border border-line bg-panel px-2 py-1.5 text-xs shadow-float"
          style={
            cx(active) / W > 0.6
              ? { right: `${(1 - (M.left + band * active) / W) * 100}%` }
              : { left: `${((M.left + band * (active + 1)) / W) * 100}%` }
          }
        >
          <div className="mb-1 font-semibold text-ink-2">
            {categories[active].label}
            {categories[active].partial ? " (periodo parcial)" : ""}
          </div>
          {series.map((s) => (
            <div key={s.id} className="flex items-center gap-2">
              <span className="inline-block h-0.5 w-3" style={{ background: COLOR[s.slot] }} />
              <span className="tabular font-semibold text-ink">
                {format(s.values[active] ?? 0)}
              </span>
              <span className="text-ink-2">{s.label}</span>
            </div>
          ))}
          {mode === "stacked" && series.length > 1 && (
            <div className="mt-0.5 border-t border-line pt-0.5">
              <span className="tabular font-semibold">{format(totals[active])}</span>{" "}
              <span className="text-ink-2">Total</span>
            </div>
          )}
          {reference && (
            <div className="flex items-center gap-2">
              <span className="inline-block w-3 border-t-[1.5px] border-dashed border-chart-goal" />
              <span className="font-semibold">
                {reference.values[active] === null ? "—" : format(reference.values[active]!)}
              </span>
              <span className="text-ink-2">{reference.label}</span>
            </div>
          )}
        </div>
      )}
    </figure>
  );
}
