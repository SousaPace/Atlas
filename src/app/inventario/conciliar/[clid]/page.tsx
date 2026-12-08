import type { Metadata } from "next";
import Link from "next/link";
import { getReconciliation } from "@/application/inventory";
import { requireUser, toActor } from "@/app/lib/session";
import { isDomainError } from "@/domain/errors";
import { prisma } from "@/infrastructure/db/prisma";
import { AppHeader } from "@/ui/app-header";
import { ReconciliationTable } from "@/ui/reconciliation-table";

export const metadata: Metadata = { title: "Conciliación de inventario" };

export default async function ReconcilePage({ params }: PageProps<"/inventario/conciliar/[clid]">) {
  const user = await requireUser();
  const { clid } = await params;
  const cl = /^[0-9a-f-]{36}$/i.test(clid)
    ? await prisma.inventoryCampaignLocation.findUnique({ where: { id: clid } })
    : null;
  let view = null;
  let error: string | null = cl ? null : "No existe esa localización de inventario.";
  if (cl) {
    try {
      view = await getReconciliation(prisma, toActor(user), cl.campaignId, cl.id);
    } catch (e) {
      if (!isDomainError(e)) throw e;
      error = e.message; // e.g. the counter of this location cannot see system quantities
    }
  }
  return (
    <>
      <AppHeader user={user} />
      <main className="flex w-full flex-1 flex-col gap-3 p-3">
        <Link href="/inventario" className="text-sm font-semibold text-wait underline">
          ← Mis asignaciones
        </Link>
        {error && (
          <p className="rounded-control border border-hold/30 bg-hold-bg p-3 font-semibold text-hold">
            {error}
          </p>
        )}
        {view && <ReconciliationTable view={view} />}
      </main>
    </>
  );
}
