import type { DisplayStatus } from "@/domain/load/status";

const STYLES: Record<DisplayStatus, { label: string; icon: string; cls: string }> = {
  OK: { label: "OK", icon: "✓", cls: "bg-ok-bg text-ok border-ok" },
  HOLD: { label: "HOLD", icon: "⛔", cls: "bg-hold-bg text-hold border-hold" },
  BLOCKED: { label: "BLOQUEADA", icon: "■", cls: "bg-hold-bg text-hold border-hold" },
  REWORK: { label: "RETRABAJO", icon: "↻", cls: "bg-warn-bg text-warn border-warn" },
  WAITING: { label: "EN ESPERA", icon: "⏸", cls: "bg-wait-bg text-wait border-wait" },
  COMPLETED: { label: "EN ALMACÉN", icon: "▣", cls: "bg-done-bg text-done border-done" },
  CLOSED: { label: "CERRADA", icon: "✕", cls: "bg-done-bg text-done border-done" },
  DEPLETED: { label: "VACÍA (0)", icon: "∅", cls: "bg-done-bg text-done border-done" },
};

/** Status is never conveyed by color alone: icon + text + border. */
export function StatusBadge({ status, size = "md" }: { status: DisplayStatus; size?: "md" | "lg" }) {
  const s = STYLES[status];
  const sz = size === "lg" ? "px-3 py-1.5 text-base" : "px-2 py-0.5 text-xs";
  return (
    <span className={`inline-flex items-center gap-1.5 rounded border-2 font-bold ${sz} ${s.cls}`}>
      <span aria-hidden>{s.icon}</span>
      {s.label}
    </span>
  );
}

export const STATUS_LABELS = Object.fromEntries(
  Object.entries(STYLES).map(([k, v]) => [k, v.label]),
) as Record<DisplayStatus, string>;
