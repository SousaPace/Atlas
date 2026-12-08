import type { ReactNode } from "react";
import { KpiCard, cx } from "./kit";

/**
 * Titled panel for dense desktop screens: white card, 1px border, semibold title, compact counter.
 * `tone` marks the section's meaning with a short colored edge next to the title — never by
 * coloring the whole panel.
 */
export function Section({
  title,
  count,
  tone = "neutral",
  children,
  actions,
  className,
  bodyClassName,
}: {
  title: string;
  count?: number;
  tone?: "neutral" | "hold" | "warn" | "wait";
  children: ReactNode;
  actions?: ReactNode;
  className?: string;
  bodyClassName?: string;
}) {
  const edge = {
    neutral: "",
    hold: "border-l-[3px] border-l-edge-critical pl-2",
    warn: "border-l-[3px] border-l-edge-warning pl-2",
    wait: "border-l-[3px] border-l-edge-info pl-2",
  }[tone];
  return (
    <section
      className={cx("min-w-0 rounded-card border border-line bg-panel shadow-card", className)}
    >
      <header className="flex flex-wrap items-center gap-2 border-b border-line px-3 py-2">
        <h2 className={cx("text-[15px] leading-5 font-semibold text-ink", edge)}>{title}</h2>
        {count !== undefined && (
          <span className="tabular rounded-badge bg-surface-2 px-1.5 text-xs font-semibold text-ink-2">
            {count}
          </span>
        )}
        <div className="ml-auto">{actions}</div>
      </header>
      <div className={bodyClassName}>{children}</div>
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
    <KpiCard
      label={label}
      value={value}
      detail={sub}
      tone={tone === "hold" ? "critical" : "default"}
    />
  );
}
