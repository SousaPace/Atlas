import type { Metadata } from "next";
import Link from "next/link";
import { requireUser } from "@/app/lib/session";
import { can, hasAtlasAccess } from "@/domain/permissions";
import { prisma } from "@/infrastructure/db/prisma";
import { AppHeader } from "@/ui/app-header";
import { ScanToLoad } from "./scan-to-load";

export const metadata: Metadata = { title: "Piso" };

export default async function FloorPage({ searchParams }: PageProps<"/piso">) {
  const user = await requireUser();
  const { denied } = await searchParams;
  // Temporary inventory functions are independent of the global role.
  const hasInventoryWork =
    (await prisma.inventoryAssignment.count({
      where: { userId: user.userId, campaign: { status: { in: ["COUNTING", "RECONCILING"] } } },
    })) > 0;
  // Argos-only roles (VISOR, PLANNER): nothing to do in Atlas, say so instead of a dead scanner.
  if (!hasAtlasAccess(user.role) && !hasInventoryWork)
    return (
      <>
        <AppHeader user={user} />
        <main className="mx-auto flex w-full max-w-xl flex-1 flex-col gap-3 p-4">
          <h1 className="text-2xl font-semibold">Sin acceso en Atlas</h1>
          <p className="text-ink-2">
            Tu usuario es de consulta en Argos. Atlas no tiene pantallas para tu rol.
          </p>
        </main>
      </>
    );
  return (
    <>
      <AppHeader user={user} />
      <main className="mx-auto flex w-full max-w-xl flex-1 flex-col gap-4 p-4">
        {denied && (
          <p className="rounded-control border border-hold/30 bg-hold-bg p-3 font-semibold text-hold">
            Tu rol no tiene acceso a esa pantalla.
          </p>
        )}
        <h1 className="text-3xl font-semibold">Escanear carga</h1>
        <ScanToLoad hideLabel />
        <p className="text-sm text-ink-3">
          Escanea el QR o el código de barras del ticket, o escribe el número de carga y presiona
          IR.
        </p>
        {/* Role modules: one big button each, no menus to hunt through on a phone */}
        <div className="grid gap-2">
          {hasInventoryWork && (
            <Link
              href="/inventario"
              className="flex h-16 items-center justify-center rounded-control border border-ok/30 bg-ok-bg text-lg font-semibold text-ok"
            >
              INVENTARIO FÍSICO
            </Link>
          )}
          {can(user.role, "load.link") && (
            <Link
              href="/piso/enlace"
              className="flex h-16 items-center justify-center rounded-control border border-line-strong bg-panel text-lg font-semibold text-brand"
            >
              ENLAZAR CARGAS
            </Link>
          )}
          {can(user.role, "shipment.load") && (
            <Link
              href="/piso/anden"
              className="flex h-16 items-center justify-center rounded-control border border-line-strong bg-panel text-lg font-semibold text-brand"
            >
              CARGAR CAMIÓN (ANDÉN)
            </Link>
          )}
          {can(user.role, "shipment.manage") && (
            <Link
              href="/embarques"
              className="flex h-16 items-center justify-center rounded-control border border-line-strong bg-panel text-lg font-semibold text-brand"
            >
              EMBARQUES
            </Link>
          )}
          {can(user.role, "return.register") && (
            <Link
              href="/devoluciones"
              className="flex h-16 items-center justify-center rounded-control border border-line-strong bg-panel text-lg font-semibold text-brand"
            >
              DEVOLUCIONES
            </Link>
          )}
          {can(user.role, "load.create") && (
            <Link
              href="/tickets/nuevo"
              className="flex h-16 items-center justify-center rounded-control border border-line-strong bg-panel text-lg font-semibold text-brand"
            >
              CREAR TICKET
            </Link>
          )}
        </div>
      </main>
    </>
  );
}
