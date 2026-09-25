import Link from "next/link";
import type { LoadRow } from "@/application/queries/admin";
import { displayLoadCode } from "@/domain/ids";
import { formatDateTime, formatQty } from "./format";
import { StatusBadge } from "./status-badge";

/** Compact desktop table of loads. Every row links to the load detail. */
export function LoadTable({ rows, empty = "Sin cargas." }: { rows: LoadRow[]; empty?: string }) {
  if (rows.length === 0) return <p className="px-2 py-3 text-sm text-ink-3">{empty}</p>;
  return (
    <div className="overflow-x-auto">
      <table className="w-full border-collapse text-sm">
        <thead>
          <tr className="border-b-2 border-ink text-left text-xs uppercase tracking-wide text-ink-2">
            <th className="px-2 py-1">Carga</th>
            <th className="px-2 py-1">Estado</th>
            <th className="px-2 py-1">PN</th>
            <th className="px-2 py-1">SO</th>
            <th className="px-2 py-1">Ubicación</th>
            <th className="px-2 py-1 text-right">Piezas</th>
            <th className="px-2 py-1">Actualizada</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.code} className="border-b border-line hover:bg-canvas">
              <td className="px-2 py-1 font-mono font-bold">
                <Link
                  href={`/admin/cargas/${r.code}`}
                  className="text-wait underline-offset-2 hover:underline"
                >
                  {displayLoadCode(r.code, r.revision)}
                </Link>
              </td>
              <td className="px-2 py-1">
                <StatusBadge status={r.status} />
              </td>
              <td className="px-2 py-1">{r.partNumber}</td>
              <td className="px-2 py-1">{r.shopOrder}</td>
              <td className="px-2 py-1">{r.location}</td>
              <td className="px-2 py-1 text-right font-bold">{formatQty(r.quantity)}</td>
              <td className="px-2 py-1 whitespace-nowrap text-ink-2">
                {formatDateTime(r.updatedAt)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
