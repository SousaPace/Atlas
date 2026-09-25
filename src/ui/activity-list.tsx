import Link from "next/link";
import type { ActivityItem } from "@/application/queries/admin";
import { describeEvent } from "./event-text";
import { formatDateTime } from "./format";

export function ActivityList({ items }: { items: ActivityItem[] }) {
  if (items.length === 0) return <p className="p-2 text-sm text-ink-3">Sin actividad.</p>;
  return (
    <ol className="divide-y divide-line text-sm">
      {items.map((a) => {
        const d = describeEvent(a.type, a.payload);
        return (
          <li key={a.id} className="grid grid-cols-[7.5rem_1fr] gap-x-2 px-2 py-1">
            <span className="whitespace-nowrap text-xs text-ink-2">{formatDateTime(a.at)}</span>
            <span>
              <Link
                href={`/admin/cargas/${a.loadCode}`}
                className="font-mono font-bold text-wait hover:underline"
              >
                {a.loadCode}
              </Link>{" "}
              <b>{d.title}</b> · {a.actor}
              {d.detail && <span className="block text-xs text-ink-2">{d.detail}</span>}
            </span>
          </li>
        );
      })}
    </ol>
  );
}
