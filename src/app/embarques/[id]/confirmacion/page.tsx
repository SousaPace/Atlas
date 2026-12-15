import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import { getShipment } from "@/application/queries/operations";
import { requirePermission } from "@/app/lib/session";
import { can } from "@/domain/permissions";
import { plantTimeZone } from "@/domain/shifts";
import { contentBySoPn, scheduleParts, shipmentReadiness } from "@/domain/shipping";
import { getShiftHistory } from "@/infrastructure/config/shift-schedule";
import { prisma } from "@/infrastructure/db/prisma";
import { AppHeader } from "@/ui/app-header";
import { formatDateTime, formatQty, formatTime } from "@/ui/format";
import { ConfirmationActions } from "./confirmation-actions";

export const metadata: Metadata = { title: "Confirmación de embarque" };

/**
 * BR-52: letter-size confirmation sheet of a shipment, printed at the dock once every planned
 * load (= box) is on the truck. Printing it unlocks "embarcado".
 */
export default async function ConfirmationPage({
  params,
}: PageProps<"/embarques/[id]/confirmacion">) {
  const user = await requirePermission("shipment.load");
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
  const sched = scheduleParts(
    {
      dock: s.dock,
      windowStart: s.windowStart ? new Date(s.windowStart) : null,
      windowEnd: s.windowEnd ? new Date(s.windowEnd) : null,
    },
    timeZone,
  );
  const ready = shipmentReadiness(s.items, s.confirmationPrintedAt);
  const content = contentBySoPn(s.items);
  const pieces = s.items.reduce((a, i) => a + i.quantity, 0);
  const cell = "border border-black/40 px-2 py-1";

  return (
    <>
      <AppHeader user={user} />
      <main className="flex w-full flex-1 flex-col gap-3 p-3 sm:px-4 print:p-0">
        <div className="flex flex-wrap items-center gap-3 print:hidden">
          <Link
            href={can(user.role, "shipment.manage") ? `/embarques/${s.id}` : "/piso/anden"}
            className="text-sm font-semibold text-wait underline"
          >
            ← Volver
          </Link>
          <ConfirmationActions
            shipment={{
              id: s.id,
              number: s.number,
              status: s.status,
              canPrint: ready.canPrint,
              canShip: ready.canShip,
              blocker: ready.blocker,
              printedAt: s.confirmationPrintedAt,
              items: s.items.map((i) => ({ itemId: i.id, quantity: i.quantity })),
            }}
            mayShip={can(user.role, "shipment.ship")}
          />
        </div>

        <article className="mx-auto w-full max-w-[8.5in] bg-white p-8 text-[12px] text-black shadow-card print:max-w-none print:p-0 print:shadow-none">
          <header className="flex items-start justify-between border-b-2 border-black pb-3">
            <div>
              {/* Document for the customer and the carrier: the company's logo, not the app's. */}
              <Image
                src="/brand/orion-castings-dark-2026-12-15.png"
                alt="Orion Castings"
                width={552}
                height={122}
                unoptimized
                className="h-auto w-[180px]"
              />
              <h1 className="mt-2 text-xl font-bold">Confirmación de embarque</h1>
            </div>
            <div className="text-right">
              <div className="font-mono text-2xl font-bold">{s.number}</div>
              <div>Impresa {formatDateTime(new Date())}</div>
            </div>
          </header>

          <section className="grid grid-cols-2 gap-x-6 gap-y-1 py-3 text-[13px]">
            <div>
              <b>Cliente:</b> {s.customer ?? "—"}
            </div>
            <div>
              <b>Andén:</b> {sched?.dock ?? "—"}
            </div>
            <div>
              <b>Fecha:</b> {sched?.date ?? "—"}
            </div>
            <div>
              <b>Ventana de atención:</b> {sched ? `${sched.start}–${sched.end}` : "—"}
            </div>
            <div>
              <b>Cajas:</b> {s.items.length} ({ready.loaded} escaneadas en el camión)
            </div>
            <div>
              <b>Piezas:</b> {formatQty(pieces)}
            </div>
          </section>

          <h2 className="mt-2 mb-1 font-bold">Contenido por SO y número de parte</h2>
          <table className="w-full border-collapse">
            <thead>
              <tr className="bg-black/5 text-left">
                <th className={cell}>SO</th>
                <th className={cell}>Número de parte</th>
                <th className={`${cell} text-right`}>Cajas</th>
                <th className={`${cell} text-right`}>Piezas</th>
              </tr>
            </thead>
            <tbody>
              {content.map((g) => (
                <tr key={`${g.shopOrder}-${g.partNumber}`}>
                  <td className={cell}>{g.shopOrder}</td>
                  <td className={cell}>{g.partNumber}</td>
                  <td className={`${cell} text-right`}>{g.boxes}</td>
                  <td className={`${cell} text-right`}>{formatQty(g.pieces)}</td>
                </tr>
              ))}
            </tbody>
          </table>

          <h2 className="mt-4 mb-1 font-bold">Detalle de cajas</h2>
          <table className="w-full border-collapse">
            <thead>
              <tr className="bg-black/5 text-left">
                <th className={cell}>Carga</th>
                <th className={cell}>SO</th>
                <th className={cell}>Número de parte</th>
                <th className={`${cell} text-right`}>Piezas</th>
                <th className={cell}>Subida al camión</th>
              </tr>
            </thead>
            <tbody>
              {s.items.map((i) => (
                <tr key={i.id}>
                  <td className={`${cell} font-mono`}>{i.loadCode}</td>
                  <td className={cell}>{i.shopOrder}</td>
                  <td className={cell}>{i.partNumber}</td>
                  <td className={`${cell} text-right`}>{formatQty(i.quantity)}</td>
                  <td className={cell}>{i.loadedAt ? `✓ ${formatTime(i.loadedAt)}` : "FALTA"}</td>
                </tr>
              ))}
            </tbody>
          </table>

          <section className="mt-16 grid grid-cols-3 gap-8 text-center">
            {["Almacén", "Montacarguista", "Transportista"].map((who) => (
              <div key={who} className="border-t border-black pt-1">
                {who}
                <div className="text-[11px] text-black/60">Nombre y firma</div>
              </div>
            ))}
          </section>
        </article>
      </main>
    </>
  );
}
