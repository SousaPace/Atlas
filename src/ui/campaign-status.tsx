import { ClipboardPen, Lock, ScanLine, Scale } from "lucide-react";
import { STATUS_LABELS, type CampaignStatus } from "@/domain/inventory/access";
import { Badge, type Tone } from "./kit";

/** Preparation · counting · reconciliation · closed: icon + text, never color alone. */
const STYLE: Record<CampaignStatus, { tone: Tone; icon: typeof Lock }> = {
  DRAFT: { tone: "neutral", icon: ClipboardPen },
  COUNTING: { tone: "info", icon: ScanLine },
  RECONCILING: { tone: "warning", icon: Scale },
  CLOSED: { tone: "neutral", icon: Lock },
};

export function CampaignStatusBadge({ status }: { status: CampaignStatus }) {
  const { tone, icon: Icon } = STYLE[status];
  return (
    <Badge tone={tone}>
      <Icon size={12} aria-hidden />
      {STATUS_LABELS[status]}
    </Badge>
  );
}
