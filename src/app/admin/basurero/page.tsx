import type { Metadata } from "next";
import Link from "next/link";
import { Trash2 } from "lucide-react";
import { listTrash, purgeExpiredTrash } from "@/application/load-trash";
import { requirePermission } from "@/app/lib/session";
import { can, isReadOnlyRole } from "@/domain/permissions";
import { TRASH_RETENTION_DAYS } from "@/domain/load/trash";
import { prisma } from "@/infrastructure/db/prisma";
import { formatDateTime, formatQty } from "@/ui/format";
import { Banner, EmptyState, table as t } from "@/ui/kit";
import { Section } from "@/ui/section";
import { TrashRowActions } from "./trash-row-actions";

export const metadata: Metadata = { title: "Basurero" };

const DAY_MS = 24 * 60 * 60 * 1000;

/** BR-45: loads sent to the trash, restorable until their purge date. */
export default async function TrashPage({ searchParams }: PageProps<"/admin/basurero">) {
  const user = await requirePermission("admin.view");
  const sp = await searchParams;
  // The hourly job also does this; here the list never shows a load already past its date.
  const now = new Date();
  await purgeExpiredTrash({ db: prisma, clock: () => now });
  const rows = await listTrash(prisma);
  const canAct = can(user.role, "load.trash") && !isReadOnlyRole(user.role);
  const purged = typeof sp.eliminada === "string" ? sp.eliminada : null;

  return (
    <>
      {purged && (
        <Banner tone="success" role="status">
          {purged} se eliminó por completo. Solo queda su línea en la auditoría.
        </Banner>
      )}
      <Banner tone="info" icon={Trash2}>
        Cargas creadas por error. No aparecen en inventario, piso, búsquedas ni estadísticas. Se
        pueden reactivar durante {TRASH_RETENTION_DAYS} días; después se eliminan por completo
        solas. Solo se mandan al basurero cargas sin actividad (recién creadas), desde su ficha.
      </Banner>
      <Section title="Basurero" count={rows.length}>
        {rows.length === 0 ? (
          <EmptyState className="px-3">El basurero está vacío.</EmptyState>
        ) : (
          <div className={t.wrap}>
            <table className={t.table}>
              <thead className={t.thead}>
                <tr>
                  <th className={t.th}>Carga</th>
                  <th className={t.th}>PN</th>
                  <th className={t.th}>Shop Order</th>
                  <th className={t.thNum}>Piezas</th>
                  <th className={t.th}>Creada</th>
                  <th className={t.th}>Al basurero</th>
                  <th className={t.th}>Motivo</th>
                  <th className={t.th}>Se elimina</th>
                  {canAct && <th className={t.th}>Acciones</th>}
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => {
                  const days = Math.max(
                    0,
                    Math.ceil((r.purgeAt.getTime() - now.getTime()) / DAY_MS),
                  );
                  return (
                    <tr key={r.code} className={t.tr}>
                      <td className={t.td}>
                        <Link href={`/admin/cargas/${r.code}`} className={t.link}>
                          {r.code}
                        </Link>
                      </td>
                      <td className={`${t.td} ${t.mono}`}>{r.partNumber}</td>
                      <td className={`${t.td} ${t.mono}`}>{r.shopOrder}</td>
                      <td className={t.tdNum}>{formatQty(r.quantity)}</td>
                      <td className={`${t.td} whitespace-nowrap`}>
                        {formatDateTime(r.createdAt)}
                        <div className="text-xs text-ink-3">{r.createdBy}</div>
                      </td>
                      <td className={`${t.td} whitespace-nowrap`}>
                        {formatDateTime(r.trashedAt)}
                        <div className="text-xs text-ink-3">{r.trashedBy}</div>
                      </td>
                      <td className={t.td}>{r.reason}</td>
                      <td className={`${t.td} whitespace-nowrap`}>
                        {formatDateTime(r.purgeAt)}
                        <div className="text-xs font-semibold text-hold">
                          {days === 0 ? "hoy" : days === 1 ? "en 1 día" : `en ${days} días`}
                        </div>
                      </td>
                      {canAct && (
                        <td className={t.td}>
                          <TrashRowActions code={r.code} version={r.version} />
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Section>
    </>
  );
}
