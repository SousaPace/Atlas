import type { Metadata } from "next";
import Link from "next/link";
import { getShipment } from "@/application/queries/operations";
import { requirePermission } from "@/app/lib/session";
import { plantDateOf, plantTimeZone } from "@/domain/shifts";
import { scheduleParts } from "@/domain/shipping";
import { getShiftHistory } from "@/infrastructure/config/shift-schedule";
import { prisma } from "@/infrastructure/db/prisma";
import { AppHeader } from "@/ui/app-header";
import { formatDateTime, formatMoney, formatQty } from "@/ui/format";
import { ScheduleForm } from "./schedule-form";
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
        <main className="p-4 font-semibold text-hold">No existe el embarque.</main>
      </>
    );
  }
  const timeZone = plantTimeZone(await getShiftHistory(prisma));
  const schedule = scheduleParts(
    {
      dock: s.dock,
      windowStart: s.windowStart ? new Date(s.windowStart) : null,
      windowEnd: s.windowEnd ? new Date(s.windowEnd) : null,
    },
    timeZone,
  );
  const pieces = s.items.reduce((a, i) => a + i.quantity, 0);
  const value = s.items.reduce((a, i) => a + (i.value ?? 0), 0);
  return (
    <>
      <AppHeader user={user} />
      <main className="flex w-full flex-1 flex-col gap-3 p-3 sm:px-4 xl:px-5">
        <Link href="/embarques" className="text-sm font-semibold text-wait underline">
          ← Embarques
        </Link>
        <section className="flex flex-wrap items-start justify-between gap-3 rounded-card border border-line bg-panel p-3 shadow-card">
          <div>
            <h1 className="font-mono text-2xl font-semibold">{s.number}</h1>
            <p className="text-sm text-ink-2">
              Cliente: {s.customer ?? "—"} · creado {formatDateTime(s.createdAt)} por {s.createdBy}
            </p>
          </div>
          <div className="text-right">
            <div
              className={`inline-block rounded-badge border px-2 py-0.5 text-sm font-semibold ${s.status === "SHIPPED" ? "border-done/25 bg-done-bg text-done" : s.status === "CANCELLED" ? "border-hold/30 bg-hold-bg text-hold" : "border-wait/30 bg-wait-bg text-wait"}`}
            >
              {{ DRAFT: "BORRADOR", SHIPPED: "EMBARCADO", CANCELLED: "CANCELADO" }[s.status]}
            </div>
            <div className="text-xl font-semibold">{formatQty(pieces)} pzs</div>
            {s.status === "SHIPPED" && (
              <div className="text-sm">
                ${formatMoney(value)} · salió {formatDateTime(s.shippedAt!)} ({s.shippedBy})
              </div>
            )}
          </div>
        </section>
        <section className="flex flex-col gap-2 rounded-card border border-line bg-panel p-3 shadow-card">
          <h2 className="text-sm font-semibold text-ink-2">Cliente, andén y ventana de atención</h2>
          <ScheduleForm
            shipmentId={s.id}
            customer={s.customer}
            value={schedule}
            editable={s.status === "DRAFT"}
            today={plantDateOf(new Date(), timeZone)}
          />
        </section>
        {s.status === "SHIPPED" && (
          <p className="rounded-control border-l-[3px] border-l-silver bg-done-bg p-2 text-sm font-semibold">
            Salida FOB definitiva: el embarque no se reabre. Cualquier regreso de material se
            registra como devolución.
          </p>
        )}
        <ShipmentEditor shipment={s} />
      </main>
    </>
  );
}
