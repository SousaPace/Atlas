import type { Metadata } from "next";
import Link from "next/link";
import { listShipments } from "@/application/queries/operations";
import { requirePermission } from "@/app/lib/session";
import { prisma } from "@/infrastructure/db/prisma";
import { AppHeader } from "@/ui/app-header";
import { formatDateTime, formatMoney, formatQty, formatTime } from "@/ui/format";
import { NewShipment } from "./new-shipment";

export const metadata: Metadata = { title: "Embarques" };

const STATUS = { DRAFT: "Borrador", SHIPPED: "Embarcado (FOB)", CANCELLED: "Cancelado" } as const;

export default async function ShipmentsPage() {
  const user = await requirePermission("shipment.manage");
  const rows = await listShipments(prisma);
  return (
    <>
      <AppHeader user={user} />
      <main className="flex w-full flex-1 flex-col gap-3 p-3 sm:px-4 xl:px-5">
        <div className="flex flex-wrap items-end justify-between gap-2">
          <h1 className="text-2xl font-semibold">Embarques</h1>
          <Link href="/tablero/almacen" className="text-sm font-semibold text-wait underline">
            Tablero de almacén
          </Link>
          <NewShipment />
        </div>
        <div className="overflow-x-auto rounded-control border border-line bg-panel">
          <table className="w-full text-sm">
            <thead>
              <tr className="bg-surface-2 text-left text-xs font-semibold text-ink-3">
                <th className="px-2 py-1">Número</th>
                <th className="px-2 py-1">Cliente</th>
                <th className="px-2 py-1">Estado</th>
                <th className="px-2 py-1">Andén · ventana</th>
                <th className="px-2 py-1 text-right">Partidas</th>
                <th className="px-2 py-1 text-right">Piezas</th>
                <th className="px-2 py-1 text-right">Valor</th>
                <th className="px-2 py-1">Fecha</th>
              </tr>
            </thead>
            <tbody>
              {rows.length === 0 && (
                <tr>
                  <td colSpan={8} className="p-3 text-ink-3">
                    Sin embarques.
                  </td>
                </tr>
              )}
              {rows.map((s) => (
                <tr key={s.id} className="border-b border-line">
                  <td className="px-2 py-1 font-mono font-semibold">
                    <Link href={`/embarques/${s.id}`} className="text-wait underline">
                      {s.number}
                    </Link>
                  </td>
                  <td className="px-2 py-1">{s.customer ?? "—"}</td>
                  <td className="px-2 py-1 font-semibold">{STATUS[s.status]}</td>
                  <td className="px-2 py-1 whitespace-nowrap">
                    {s.dock && s.windowStart && s.windowEnd
                      ? `${s.dock} · ${formatDateTime(s.windowStart)}–${formatTime(s.windowEnd)}`
                      : "—"}
                  </td>
                  <td className="px-2 py-1 text-right">{s.items}</td>
                  <td className="px-2 py-1 text-right font-semibold">{formatQty(s.pieces)}</td>
                  <td className="px-2 py-1 text-right">
                    {s.status === "SHIPPED" ? `$${formatMoney(s.value)}` : "—"}
                  </td>
                  <td className="px-2 py-1 whitespace-nowrap">
                    {formatDateTime(s.shippedAt ?? s.createdAt)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </main>
    </>
  );
}
