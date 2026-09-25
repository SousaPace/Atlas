import type { Metadata } from "next";
import Link from "next/link";
import { getShipment } from "@/application/queries/operations";
import { requirePermission } from "@/app/lib/session";
import { prisma } from "@/infrastructure/db/prisma";
import { AppHeader } from "@/ui/app-header";
import { formatDateTime, formatMoney, formatQty } from "@/ui/format";
import { ShipmentEditor } from "./shipment-editor";

export const metadata: Metadata = { title: "Embarque" };

export default async function ShipmentPage({ params }: PageProps<"/embarques/[id]">) {
  const user = await requirePermission("shipment.manage");
  const { id } = await params;
  const s = await getShipment(prisma, id);
  if (!s) {
    return (
      <>
        <AppHeader user={user} />
        <main className="p-4 font-bold text-hold">No existe el embarque.</main>
      </>
    );
  }
  const pieces = s.items.reduce((a, i) => a + i.quantity, 0);
  const value = s.items.reduce((a, i) => a + (i.value ?? 0), 0);
  return (
    <>
      <AppHeader user={user} />
      <main className="mx-auto flex w-full max-w-4xl flex-1 flex-col gap-3 p-3">
        <Link href="/embarques" className="text-sm font-semibold text-wait underline">
          ← Embarques
        </Link>
        <section className="flex flex-wrap items-start justify-between gap-3 rounded border-2 border-ink bg-panel p-3">
          <div>
            <h1 className="font-mono text-2xl font-black">{s.number}</h1>
            <p className="text-sm text-ink-2">
              Cliente: {s.customer ?? "—"} · creado {formatDateTime(s.createdAt)} por {s.createdBy}
            </p>
          </div>
          <div className="text-right">
            <div
              className={`inline-block rounded border-2 px-2 py-0.5 font-black ${s.status === "SHIPPED" ? "border-done bg-done-bg" : s.status === "CANCELLED" ? "border-hold bg-hold-bg text-hold" : "border-wait bg-wait-bg text-wait"}`}
            >
              {{ DRAFT: "BORRADOR", SHIPPED: "EMBARCADO", CANCELLED: "CANCELADO" }[s.status]}
            </div>
            <div className="text-xl font-black">{formatQty(pieces)} pzs</div>
            {s.status === "SHIPPED" && (
              <div className="text-sm">
                ${formatMoney(value)} · salió {formatDateTime(s.shippedAt!)} ({s.shippedBy})
              </div>
            )}
          </div>
        </section>
        {s.status === "SHIPPED" && (
          <p className="rounded border-l-4 border-done bg-done-bg p-2 text-sm font-semibold">
            Salida FOB definitiva: el embarque no se reabre. Cualquier regreso de material se
            registra como devolución.
          </p>
        )}
        <ShipmentEditor shipment={s} />
      </main>
    </>
  );
}
