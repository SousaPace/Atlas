import Link from "next/link";
import type { LoadRow } from "@/application/queries/admin";
import { displayLoadCode } from "@/domain/ids";
import { formatDateTime, formatQty } from "./format";
import { EmptyState, table as t } from "./kit";
import { StatusBadge } from "./status-badge";

/** Compact desktop table of loads. Every row links to the load detail. */
export function LoadTable({ rows, empty = "Sin cargas." }: { rows: LoadRow[]; empty?: string }) {
  if (rows.length === 0) return <EmptyState className="px-3">{empty}</EmptyState>;
  return (
    <div className={t.wrap}>
      <table className={t.table}>
        <thead className={t.thead}>
          <tr>
            <th className={t.th}>Carga</th>
            <th className={t.th}>Estado</th>
            <th className={t.th}>PN</th>
            <th className={t.th}>SO</th>
            <th className={t.th}>Ubicación</th>
            <th className={t.thNum}>Piezas</th>
            <th className={t.th}>Actualizada</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.code} className={t.tr}>
              <td className={`${t.td} whitespace-nowrap`}>
                <Link href={`/admin/cargas/${r.code}`} className={t.link}>
                  {displayLoadCode(r.code, r.revision)}
                </Link>
              </td>
              <td className={t.td}>
                <StatusBadge status={r.status} />
              </td>
              <td className={`${t.td} ${t.mono} whitespace-nowrap`}>{r.partNumber}</td>
              <td className={`${t.td} ${t.mono} whitespace-nowrap`}>{r.shopOrder}</td>
              <td className={t.td}>{r.location}</td>
              <td className={`${t.tdNum} font-semibold`}>{formatQty(r.quantity)}</td>
              <td className={`${t.td} tabular whitespace-nowrap text-ink-3`}>
                {formatDateTime(r.updatedAt)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
