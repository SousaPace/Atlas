import type { LucideIcon } from "lucide-react";
import {
  Ban,
  CircleCheck,
  CirclePause,
  CircleSlash,
  CircleX,
  OctagonMinus,
  RotateCcw,
  Trash2,
  Warehouse,
} from "lucide-react";
import type { DisplayStatus } from "@/domain/load/status";
import { DISPLAY_STATUS_LABELS as L } from "./status-labels";

/** HOLD and BLOQUEADA share the critical color but never the symbol or the name. */
const STYLES: Record<DisplayStatus, { label: string; icon: LucideIcon; cls: string }> = {
  OK: { label: L.OK, icon: CircleCheck, cls: "bg-ok-bg text-ok border-ok/30" },
  HOLD: { label: L.HOLD, icon: OctagonMinus, cls: "bg-hold-bg text-hold border-hold/30" },
  BLOCKED: { label: L.BLOCKED, icon: Ban, cls: "bg-hold-bg text-hold border-hold/30" },
  REWORK: { label: L.REWORK, icon: RotateCcw, cls: "bg-warn-bg text-warn border-warn/30" },
  WAITING: { label: L.WAITING, icon: CirclePause, cls: "bg-wait-bg text-wait border-wait/30" },
  COMPLETED: { label: L.COMPLETED, icon: Warehouse, cls: "bg-done-bg text-done border-done/25" },
  CLOSED: { label: L.CLOSED, icon: CircleX, cls: "bg-done-bg text-done border-done/25" },
  DEPLETED: { label: L.DEPLETED, icon: CircleSlash, cls: "bg-done-bg text-done border-done/25" },
  TRASHED: { label: L.TRASHED, icon: Trash2, cls: "bg-hold-bg text-hold border-hold/30" },
};

/** Status is never conveyed by color alone: icon + text, on a soft tone with a hairline border. */
export function StatusBadge({
  status,
  size = "md",
}: {
  status: DisplayStatus;
  size?: "md" | "lg";
}) {
  const s = STYLES[status];
  const Icon = s.icon;
  const sz =
    size === "lg" ? "gap-1.5 px-3 py-1.5 text-base" : "gap-1 px-1.5 py-0.5 text-[11px] leading-4";
  return (
    <span
      className={`inline-flex items-center rounded-badge border font-semibold whitespace-nowrap ${sz} ${s.cls}`}
    >
      <Icon size={size === "lg" ? 18 : 13} strokeWidth={2.25} aria-hidden className="shrink-0" />
      {s.label}
    </span>
  );
}

export const STATUS_LABELS = Object.fromEntries(
  Object.entries(STYLES).map(([k, v]) => [k, v.label]),
) as Record<DisplayStatus, string>;
