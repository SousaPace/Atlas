import Link from "next/link";
import type { ActivityItem } from "@/application/queries/admin";
import { describeEvent } from "./event-text";
import { formatDateTime } from "./format";
import { EmptyState } from "./kit";

/** Operational timeline: when · which load · what happened · who, then the details. */
export function ActivityList({ items }: { items: ActivityItem[] }) {
  if (items.length === 0) return <EmptyState className="px-3">Sin actividad.</EmptyState>;
  return (
    <ol className="divide-y divide-line text-[13px]">
      {items.map((a) => {
        const d = describeEvent(a.type, a.payload);
        return (
          <li key={a.id} className="flex flex-col gap-0.5 px-3 py-2 hover:bg-hover">
            <div className="flex flex-wrap items-baseline gap-x-2">
              <time className="tabular text-xs whitespace-nowrap text-ink-3">
                {formatDateTime(a.at)}
              </time>
              <Link
                href={`/admin/cargas/${a.loadCode}`}
                className="font-mono text-[12.5px] font-medium text-wait underline-offset-2 hover:underline"
              >
                {a.loadCode}
              </Link>
            </div>
            <div className="text-ink">
              <span className="font-semibold">{d.title}</span>
              <span className="text-ink-3"> · {a.actor}</span>
            </div>
            {d.detail && <div className="text-xs leading-snug text-ink-3">{d.detail}</div>}
          </li>
        );
      })}
    </ol>
  );
}
