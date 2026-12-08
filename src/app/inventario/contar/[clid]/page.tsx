import type { Metadata } from "next";
import Link from "next/link";
import { locationAccessFor, myCaptures } from "@/application/inventory";
import { requireUser, toActor } from "@/app/lib/session";
import { prisma } from "@/infrastructure/db/prisma";
import { AppHeader } from "@/ui/app-header";
import { BlindCounter } from "./blind-counter";

export const metadata: Metadata = { title: "Conteo ciego" };

export default async function CountPage({ params }: PageProps<"/inventario/contar/[clid]">) {
  const user = await requireUser();
  const { clid } = await params;
  const cl = /^[0-9a-f-]{36}$/i.test(clid)
    ? await prisma.inventoryCampaignLocation.findUnique({
        where: { id: clid },
        include: { location: true, campaign: true },
      })
    : null;
  const captures = cl ? await myCaptures(prisma, toActor(user), cl.id) : [];
  const access = cl ? await locationAccessFor(prisma, toActor(user), cl.id) : null;
  return (
    <>
      <AppHeader user={user} />
      <main className="mx-auto flex w-full max-w-xl flex-1 flex-col gap-3 p-3">
        {!cl ? (
          <p className="font-semibold text-hold">No existe esa localización de inventario.</p>
        ) : (
          <>
            <div>
              <div className="text-xs font-medium text-ink-3">{cl.campaign.name}</div>
              <h1 className="text-2xl font-semibold">
                {cl.location.code} · {cl.location.name}
              </h1>
              <p className="mt-1 rounded-control border-l-[3px] border-l-edge-info bg-wait-bg p-2 text-sm font-semibold text-wait">
                CONTEO CIEGO: captura lo que ves físicamente. ATLAS no muestra la cantidad del
                sistema.
              </p>
            </div>
            {access?.canCount ? (
              <BlindCounter campaignLocationId={cl.id} captures={captures} />
            ) : (
              <p className="rounded-control border border-hold/30 bg-hold-bg p-3 font-semibold text-hold">
                {access?.isCounter
                  ? "El conteo de esta campaña no está abierto."
                  : "No estás asignado como Contador en esta localización."}
              </p>
            )}
          </>
        )}
        <Link href="/inventario" className="text-center font-semibold text-wait underline">
          Volver a mis asignaciones
        </Link>
      </main>
    </>
  );
}
