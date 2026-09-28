import Link from "next/link";
import type { ReactNode } from "react";

/** Horizontal ranking bars (≤ 24px, rounded data end, value at the tip in ink). */
export function BarList({
  rows,
  format = (n) => new Intl.NumberFormat("es-MX").format(n),
  empty = "Sin datos en el periodo.",
  max,
}: {
  rows: { key: string; label: ReactNode; value: number; sub?: string; href?: string }[];
  format?: (n: number) => string;
  empty?: string;
  max?: number;
}) {
  if (!rows.length) return <p className="px-2 py-3 text-sm text-ink-3">{empty}</p>;
  const top = max ?? Math.max(...rows.map((r) => r.value), 1);
  return (
    <ul className="flex flex-col gap-1.5 px-2 py-2">
      {rows.map((r) => (
        <li
          key={r.key}
          className="grid grid-cols-[minmax(7rem,14rem)_1fr] items-center gap-2 text-sm"
        >
          <span className="truncate" title={typeof r.label === "string" ? r.label : undefined}>
            {r.href ? (
              <Link href={r.href} className="text-wait underline-offset-2 hover:underline">
                {r.label}
              </Link>
            ) : (
              r.label
            )}
          </span>
          <span
            className="flex items-center gap-2"
            title={`${format(r.value)}${r.sub ? ` · ${r.sub}` : ""}`}
          >
            <span
              className="h-3.5 rounded-r bg-series-1"
              style={{
                width: `${Math.max((r.value / top) * 100, r.value > 0 ? 1 : 0)}%`,
                maxWidth: "calc(100% - 5rem)",
              }}
            />
            <span className="whitespace-nowrap font-bold">{format(r.value)}</span>
            {r.sub && <span className="whitespace-nowrap text-xs text-ink-2">{r.sub}</span>}
          </span>
        </li>
      ))}
    </ul>
  );
}

export type Column<T> = {
  header: string;
  cell: (row: T) => ReactNode;
  align?: "right";
};

export function StatTable<T>({
  rows,
  columns,
  rowKey,
  empty = "Sin datos en el periodo.",
}: {
  rows: T[];
  columns: Column<T>[];
  rowKey: (row: T) => string;
  empty?: string;
}) {
  if (!rows.length) return <p className="px-2 py-3 text-sm text-ink-3">{empty}</p>;
  return (
    <div className="overflow-x-auto">
      <table className="w-full border-collapse text-sm">
        <thead>
          <tr className="border-b-2 border-ink text-left text-xs uppercase tracking-wide text-ink-2">
            {columns.map((c) => (
              <th key={c.header} className={`px-2 py-1 ${c.align === "right" ? "text-right" : ""}`}>
                {c.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={rowKey(r)} className="border-b border-line hover:bg-canvas">
              {columns.map((c) => (
                <td
                  key={c.header}
                  className={`px-2 py-1 ${c.align === "right" ? "text-right tabular-nums" : ""}`}
                >
                  {c.cell(r)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** The same numbers as a chart, one click away (the chart never gates a value). */
export function ChartTable({ children }: { children: ReactNode }) {
  return (
    <details className="border-t border-line px-1 pt-1 text-sm">
      <summary className="cursor-pointer text-xs font-bold uppercase text-ink-2">Ver tabla</summary>
      {children}
    </details>
  );
}

export type StatNote = {
  kind: "DATA_GAP" | "BR" | "INFO";
  id?: string;
  title: string;
  body: string;
};

const NOTE_STYLE: Record<StatNote["kind"], { tag: string; cls: string }> = {
  DATA_GAP: { tag: "DATA GAP", cls: "border-warn bg-warn-bg text-warn" },
  BR: { tag: "BUSINESS RULE REQUIRED", cls: "border-wait bg-wait-bg text-wait" },
  INFO: { tag: "Cómo se calcula", cls: "border-line bg-canvas text-ink-2" },
};

export function Notes({ notes }: { notes: StatNote[] }) {
  if (!notes.length) return null;
  return (
    <details className="rounded border border-line bg-panel" open={false}>
      <summary className="cursor-pointer px-2 py-1.5 text-sm font-bold">
        Cómo se calcula · DATA GAP · reglas pendientes ({notes.length})
      </summary>
      <ul className="flex flex-col gap-1.5 px-2 pb-2">
        {notes.map((n) => (
          <li key={`${n.kind}-${n.id ?? n.title}`} className="text-sm">
            <span
              className={`mr-2 rounded border px-1 text-[11px] font-black ${NOTE_STYLE[n.kind].cls}`}
            >
              {NOTE_STYLE[n.kind].tag}
              {n.id ? ` ${n.id}` : ""}
            </span>
            <span className="font-bold">{n.title}.</span>{" "}
            <span className="text-ink-2">{n.body}</span>
          </li>
        ))}
      </ul>
    </details>
  );
}

/** Shown when the active filters include one that this section cannot use. */
export function NotApplicable({ items }: { items: string[] }) {
  if (!items.length) return null;
  return (
    <p className="rounded border border-line bg-canvas px-2 py-1 text-xs text-ink-2">
      No aplica a esta sección: {items.join(" · ")}.
    </p>
  );
}
