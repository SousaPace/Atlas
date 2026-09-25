import type { Metadata } from "next";
import Link from "next/link";
import { getCampaignAdmin, getReconciliation } from "@/application/inventory";
import { requirePermission, toActor } from "@/app/lib/session";
import { STATUS_LABELS } from "@/domain/inventory/access";
import { prisma } from "@/infrastructure/db/prisma";
import { formatDateTime } from "@/ui/format";
import { ReconciliationTable } from "@/ui/reconciliation-table";
import { CampaignEditor } from "./campaign-editor";

export const metadata: Metadata = { title: "Campaña de inventario" };

export default async function CampaignPage({
  params,
  searchParams,
}: PageProps<"/admin/inventario-fisico/[id]">) {
  const user = await requirePermission("admin.view");
  const { id } = await params;
  const { vista } = await searchParams;
  const c = await getCampaignAdmin(prisma, id);
  if (!c) return <p className="font-bold text-hold">No existe la campaña.</p>;
  const global =
    vista === "global" && c.status !== "DRAFT"
      ? await getReconciliation(prisma, toActor(user), c.id, null)
      : null;
  return (
    <>
      <Link href="/admin/inventario-fisico" className="text-sm font-semibold text-wait underline">
        ← Campañas
      </Link>
      <section className="flex flex-wrap items-end gap-x-8 gap-y-2 rounded border-2 border-ink bg-panel p-3">
        <div>
          <h1 className="text-2xl font-black">{c.name}</h1>
          <div className="text-sm text-ink-2">
            {STATUS_LABELS[c.status]} · creada {formatDateTime(c.createdAt)}
            {c.countingStartedAt &&
              ` · corte ${formatDateTime(c.countingStartedAt)} (${c.snapshotLines} cargas)`}
            {c.countingClosedAt && ` · conteo cerrado ${formatDateTime(c.countingClosedAt)}`}
            {c.closedAt && ` · cerrada ${formatDateTime(c.closedAt)}`}
          </div>
        </div>
        {c.summary && (
          <div className="flex gap-6">
            {[
              [
                "Exactitud",
                c.summary.total.accuracy === null ? "—" : `${c.summary.total.accuracy}%`,
              ],
              ["Capturas", c.captures],
              ["Faltantes", c.summary.total.shortage + c.summary.total.notCounted],
              ["Sobrantes", c.summary.total.overage + c.summary.total.unregistered],
              ["Duplicados", c.summary.total.duplicates],
              ["Por conciliar", c.summary.total.toReview],
            ].map(([k, v]) => (
              <div key={k as string}>
                <div className="text-xs font-bold uppercase text-ink-2">{k}</div>
                <div className="text-xl font-black">{v}</div>
              </div>
            ))}
          </div>
        )}
        {c.status !== "DRAFT" && (
          <Link
            href={
              vista === "global"
                ? `/admin/inventario-fisico/${c.id}`
                : `/admin/inventario-fisico/${c.id}?vista=global`
            }
            className="ml-auto font-bold text-wait underline"
          >
            {vista === "global" ? "Ver localizaciones" : "Ver conciliación global"}
          </Link>
        )}
      </section>
      {global ? <ReconciliationTable view={global} /> : <CampaignEditor campaign={c} />}
    </>
  );
}
