import type { ReactNode } from "react";

/** Compact titled panel for dense desktop screens. */
export function Section({
  title,
  count,
  tone = "neutral",
  children,
  actions,
}: {
  title: string;
  count?: number;
  tone?: "neutral" | "hold" | "warn" | "wait";
  children: ReactNode;
  actions?: ReactNode;
}) {
  const bar = {
    neutral: "border-ink",
    hold: "border-hold",
    warn: "border-warn",
    wait: "border-wait",
  }[tone];
  return (
    <section className={`rounded border border-line border-t-4 ${bar} bg-panel`}>
      <header className="flex items-center gap-2 border-b border-line px-2 py-1.5">
        <h2 className="text-sm font-black uppercase tracking-wide">{title}</h2>
        {count !== undefined && (
          <span className="rounded bg-canvas px-1.5 text-xs font-bold text-ink-2">{count}</span>
        )}
        <div className="ml-auto">{actions}</div>
      </header>
      <div className="p-1">{children}</div>
    </section>
  );
}

export function Kpi({
  label,
  value,
  sub,
  tone,
}: {
  label: string;
  value: string;
  sub?: string;
  tone?: "hold";
}) {
  return (
    <div
      className={`rounded border border-line bg-panel px-3 py-2 ${tone === "hold" ? "border-l-4 border-l-hold" : ""}`}
    >
      <div className="text-xs font-bold uppercase tracking-wide text-ink-2">{label}</div>
      <div className="text-2xl font-black">{value}</div>
      {sub && <div className="text-xs text-ink-2">{sub}</div>}
    </div>
  );
}
