import type { ComponentType } from "react";
import type { DisplayStatus } from "@/domain/load/status";
import {
  IconBlock,
  IconBox,
  IconCheck,
  IconEmpty,
  IconPause,
  IconRework,
  IconStop,
  IconX,
} from "./icons";

const STYLES: Record<DisplayStatus, { label: string; icon: ComponentType; cls: string }> = {
  OK: { label: "OK", icon: IconCheck, cls: "bg-ok-bg text-ok border-ok" },
  HOLD: { label: "HOLD", icon: IconStop, cls: "bg-hold-bg text-hold border-hold" },
  BLOCKED: { label: "BLOQUEADA", icon: IconBlock, cls: "bg-hold-bg text-hold border-hold" },
  REWORK: { label: "RETRABAJO", icon: IconRework, cls: "bg-warn-bg text-warn border-warn" },
  WAITING: { label: "EN ESPERA", icon: IconPause, cls: "bg-wait-bg text-wait border-wait" },
  COMPLETED: { label: "EN ALMACÉN", icon: IconBox, cls: "bg-done-bg text-done border-done" },
  CLOSED: { label: "CERRADA", icon: IconX, cls: "bg-done-bg text-done border-done" },
  DEPLETED: { label: "VACÍA (0)", icon: IconEmpty, cls: "bg-done-bg text-done border-done" },
};

/** Status is never conveyed by color alone: icon + text + border. */
export function StatusBadge({
  status,
  size = "md",
}: {
  status: DisplayStatus;
  size?: "md" | "lg";
}) {
  const s = STYLES[status];
  const Icon = s.icon;
  const sz = size === "lg" ? "px-3 py-1.5 text-base" : "px-2 py-0.5 text-xs";
  return (
    <span className={`inline-flex items-center gap-1.5 rounded border-2 font-bold ${sz} ${s.cls}`}>
      <Icon />
      {s.label}
    </span>
  );
}

export const STATUS_LABELS = Object.fromEntries(
  Object.entries(STYLES).map(([k, v]) => [k, v.label]),
) as Record<DisplayStatus, string>;
