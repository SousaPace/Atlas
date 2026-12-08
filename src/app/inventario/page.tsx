import type { Metadata } from "next";
import Link from "next/link";
import { myInventoryWork } from "@/application/inventory";
import { requireUser, toActor } from "@/app/lib/session";
import { FUNCTION_LABELS, STATUS_LABELS, type InventoryFunction } from "@/domain/inventory/access";
import { prisma } from "@/infrastructure/db/prisma";
import { AppHeader } from "@/ui/app-header";

export const metadata: Metadata = { title: "Inventario físico" };

/** My temporary inventory functions, per campaign location. Independent of my global role. */
export default async function MyInventoryPage() {
  const user = await requireUser();
  const work = await myInventoryWork(prisma, toActor(user));
  return (
    <>
      <AppHeader user={user} />
      <main className="mx-auto flex w-full max-w-xl flex-1 flex-col gap-3 p-3">
        <h1 className="text-2xl font-semibold">Inventario físico</h1>
        {work.length === 0 && (
          <p className="rounded-control border border-line bg-panel p-3 text-ink-2">
            No tienes asignaciones en campañas de inventario activas.
          </p>
        )}
        {work.map((w) => (
          <section
            key={w.campaignLocationId}
            className="flex flex-col gap-2 rounded-card border border-line bg-panel p-3 shadow-card"
          >
            <div className="text-xs font-medium text-ink-3">
              {w.campaign} · {STATUS_LABELS[w.status]}
            </div>
            <div className="text-xl font-semibold">
              {w.code} <span className="font-semibold">{w.name}</span>
            </div>
            <div className="text-sm">
              Tus funciones:{" "}
              <b>{w.functions.map((f) => FUNCTION_LABELS[f as InventoryFunction]).join(", ")}</b>
              {w.validated && <span className="ml-2 font-semibold text-ok">✓ Validada</span>}
            </div>
            {w.access.canCount && (
              <Link
                href={`/inventario/contar/${w.campaignLocationId}`}
                className="flex h-16 items-center justify-center rounded bg-ok text-lg font-semibold text-white"
              >
                CONTAR
              </Link>
            )}
            {w.access.canSeeSystem && w.status !== "DRAFT" && (
              <Link
                href={`/inventario/conciliar/${w.campaignLocationId}`}
                className="flex h-14 items-center justify-center rounded bg-brand text-lg font-semibold text-brand-ink"
              >
                {w.access.canValidate ? "CONCILIAR / VALIDAR" : "CONCILIAR"}
              </Link>
            )}
            {w.isCounterOnly && w.status === "RECONCILING" && (
              <p className="text-sm text-ink-2">
                El conteo está cerrado. Tus capturas quedaron registradas.
              </p>
            )}
            {w.status === "DRAFT" && (
              <p className="text-sm text-ink-2">La campaña aún no abre el conteo.</p>
            )}
          </section>
        ))}
      </main>
    </>
  );
}
