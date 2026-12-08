/**
 * ATLAS design system components (docs/DESIGN_SYSTEM.md), the same language as Argos's kit.
 * Presentational only, no hooks: usable from server and client components. Colors only through the
 * theme tokens (globals.css); never a loose hex here or in the screens.
 */
import type { LucideIcon } from "lucide-react";
import { CircleAlert, CircleCheck, Info, Inbox, TriangleAlert } from "lucide-react";
import type { ReactNode } from "react";

export const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(" ");

/* ───────────── buttons and controls (class strings: work on <button>, <a> and <Link>) ───────────── */

const control =
  "inline-flex items-center justify-center gap-1.5 rounded-control text-sm font-semibold whitespace-nowrap transition-colors duration-150 disabled:cursor-not-allowed disabled:opacity-50 motion-reduce:transition-none";
/** Orion Navy, white text: the main action of a screen or form. */
export const btnPrimary = cx(control, "h-9 bg-brand px-3 text-brand-ink hover:bg-brand-dark");
/** White with a border: every other action. */
export const btnSecondary = cx(
  control,
  "h-9 border border-line-strong bg-panel px-3 text-brand hover:bg-hover",
);
/** Destructive or consequential (discard, close, cancel a load): red text, quiet surface. */
export const btnDanger = cx(
  control,
  "h-9 border border-hold/40 bg-panel px-3 text-hold hover:bg-hold-bg",
);
/** Solid red: only for actions with serious consequences (deactivate, scrap…), after confirming. */
export const btnDangerSolid = cx(control, "h-9 bg-hold px-3 text-white hover:bg-hold/90");
/** Square, icon only (give it an aria-label and a title). */
export const btnIcon = cx(
  control,
  "h-9 w-9 border border-line-strong bg-panel text-brand hover:bg-hover",
);
/** Text inputs, selects and textareas. */
export const inputClass =
  "h-9 rounded-control border border-line-strong bg-panel px-2.5 text-sm text-ink placeholder:text-ink-disabled focus:border-accent focus:ring-2 focus:ring-accent/25 focus:outline-none disabled:bg-surface-2 disabled:text-ink-disabled";
export const labelClass = "flex flex-col gap-1 text-xs font-medium text-ink-3";

/** Segmented control (quick ranges, small tabs): wrap the items in `segmented`, each with segItem. */
export const segmented =
  "inline-flex items-center gap-0.5 rounded-control border border-line bg-panel p-0.5";
export function segItem(active: boolean): string {
  return cx(
    "rounded-[4px] px-2.5 py-1 text-xs font-semibold transition-colors duration-150 motion-reduce:transition-none",
    active ? "bg-selected text-brand" : "text-ink-3 hover:bg-hover hover:text-ink",
  );
}

/** Text tab with a 2 px Argos Blue underline when active (contextual navigation, inner tabs). */
export function tabItem(active: boolean): string {
  return cx(
    "inline-flex h-full items-center gap-1.5 border-b-2 px-1 text-sm transition-colors duration-150 motion-reduce:transition-none",
    active
      ? "border-accent font-semibold text-brand"
      : "border-transparent font-medium text-ink-3 hover:text-brand",
  );
}

/* ───────────── layout ───────────── */

/** Compact page title row: title + one-line description on the left, controls on the right. */
export function PageHeader({
  title,
  subtitle,
  right,
  className,
}: {
  title: ReactNode;
  subtitle?: ReactNode;
  right?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cx("flex flex-wrap items-center justify-between gap-x-4 gap-y-1", className)}>
      <div className="flex min-w-0 flex-wrap items-baseline gap-x-3">
        <h1 className="text-xl font-semibold text-ink">{title}</h1>
        {subtitle && <p className="text-xs text-ink-3">{subtitle}</p>}
      </div>
      {right && <div className="flex flex-wrap items-center gap-2">{right}</div>}
    </div>
  );
}

/** White card with a 1px border and an optional header row. The base of every panel. */
export function Panel({
  title,
  subtitle,
  actions,
  children,
  className,
  bodyClassName,
}: {
  title?: ReactNode;
  subtitle?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
  bodyClassName?: string;
}) {
  return (
    <section
      className={cx(
        "flex min-h-0 flex-col rounded-card border border-line bg-panel shadow-card",
        className,
      )}
    >
      {(title || actions) && <SectionHeader title={title} subtitle={subtitle} actions={actions} />}
      <div className={cx("min-h-0 flex-1", bodyClassName ?? "px-3 pb-3")}>{children}</div>
    </section>
  );
}

export function SectionHeader({
  title,
  subtitle,
  actions,
}: {
  title?: ReactNode;
  subtitle?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <header className="flex flex-wrap items-start justify-between gap-2 px-3 pt-2.5 pb-1.5">
      <div className="min-w-0">
        <h2 className="text-[15px] font-semibold text-ink">{title}</h2>
        {subtitle && <p className="text-xs text-ink-3">{subtitle}</p>}
      </div>
      {actions && <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>}
    </header>
  );
}

/* ───────────── KPIs ───────────── */

export type KpiTone = "default" | "critical" | "warning" | "gap" | "success";

const kpiTone: Record<KpiTone, { box: string; value: string }> = {
  default: { box: "border-line bg-panel", value: "text-ink" },
  critical: { box: "border-hold/25 bg-hold-bg", value: "text-hold" },
  warning: { box: "border-warn/25 bg-warn-bg", value: "text-warn" },
  success: { box: "border-ok/25 bg-ok-bg", value: "text-ok" },
  // missing data: never a number standing in for it
  gap: { box: "border-dashed border-warn/50 bg-warn-bg", value: "text-warn" },
};

/** Label (12px) · value (28px, tabular) · context (11–12px). Same height in a row. */
export function KpiCard({
  label,
  value,
  detail,
  tone = "default",
  title,
  className,
}: {
  label: ReactNode;
  value: ReactNode;
  detail?: ReactNode;
  tone?: KpiTone;
  title?: string;
  className?: string;
}) {
  const t = kpiTone[tone];
  return (
    <div
      title={title}
      className={cx(
        "flex min-w-0 flex-col rounded-card border px-3 py-2 shadow-card",
        t.box,
        className,
      )}
    >
      <div className="truncate text-xs font-medium text-ink-3">{label}</div>
      <div className={cx("tabular truncate text-[28px] leading-tight font-semibold", t.value)}>
        {value}
      </div>
      {detail && <div className="line-clamp-2 text-[11px] leading-snug text-ink-3">{detail}</div>}
    </div>
  );
}

/* ───────────── badges, alerts, empty states ───────────── */

export type Tone = "info" | "success" | "warning" | "critical" | "neutral";

export const toneClass: Record<Tone, string> = {
  info: "bg-wait-bg text-wait",
  success: "bg-ok-bg text-ok",
  warning: "bg-warn-bg text-warn",
  critical: "bg-hold-bg text-hold",
  neutral: "bg-done-bg text-done",
};

export function Badge({
  tone = "neutral",
  children,
  className,
  title,
}: {
  tone?: Tone;
  children: ReactNode;
  className?: string;
  title?: string;
}) {
  return (
    <span
      title={title}
      className={cx(
        "inline-flex items-center gap-1 rounded-badge px-1.5 py-0.5 text-[11px] font-semibold whitespace-nowrap",
        toneClass[tone],
        className,
      )}
    >
      {children}
    </span>
  );
}

const edgeClass: Record<Tone, string> = {
  info: "border-l-edge-info",
  success: "border-l-ok",
  warning: "border-l-edge-warning",
  critical: "border-l-edge-critical",
  neutral: "border-l-silver",
};
const toneIcon: Record<Tone, LucideIcon> = {
  info: Info,
  success: CircleCheck,
  warning: TriangleAlert,
  critical: CircleAlert,
  neutral: Info,
};

/**
 * Banner / operational message: soft background, 3px colored left edge, icon + text. Never a fully
 * red card. Critical and warning banners are announced (role="alert") unless `role` says otherwise.
 */
export function Banner({
  tone = "info",
  icon,
  children,
  className,
  compact,
  role,
}: {
  tone?: Tone;
  icon?: LucideIcon | null;
  children: ReactNode;
  className?: string;
  compact?: boolean;
  role?: "alert" | "status";
}) {
  const Icon = icon === null ? null : (icon ?? toneIcon[tone]);
  return (
    <div
      role={role ?? (tone === "critical" || tone === "warning" ? "alert" : undefined)}
      className={cx(
        "flex items-start gap-2 rounded-r-control border-l-[3px]",
        compact ? "px-2 py-1 text-xs" : "px-3 py-2 text-sm",
        toneClass[tone],
        edgeClass[tone],
        className,
      )}
    >
      {Icon && <Icon size={compact ? 14 : 16} aria-hidden className="mt-px shrink-0" />}
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}

/** Quiet empty state: neutral icon + the original message. Not a "success". */
export function EmptyState({
  children,
  icon: Icon = Inbox,
  className,
}: {
  children: ReactNode;
  icon?: LucideIcon;
  className?: string;
}) {
  return (
    <div className={cx("flex items-center gap-2 px-1 py-2 text-xs text-ink-3", className)}>
      <Icon size={14} aria-hidden className="shrink-0" />
      <span>{children}</span>
    </div>
  );
}

/* ───────────── tables ───────────── */

/** Dense tables: header on a light gray, 1px row dividers, numbers right-aligned and tabular. */
export const table = {
  wrap: "relative overflow-x-auto",
  table: "w-full border-collapse text-[13px]",
  thead: "sticky top-0 z-10 bg-surface-2",
  th: "px-2 py-2 text-left text-xs font-semibold text-ink-3 whitespace-nowrap",
  thNum: "px-2 py-2 text-right text-xs font-semibold text-ink-3 whitespace-nowrap",
  tr: "border-b border-line last:border-b-0 hover:bg-hover",
  td: "px-2 py-1.5 text-ink",
  tdNum: "tabular px-2 py-1.5 text-right text-ink",
  /** Technical identifiers: load IDs, part numbers, shop orders. */
  mono: "font-mono text-[12.5px]",
  link: "font-mono font-medium text-wait underline-offset-2 hover:underline",
} as const;
