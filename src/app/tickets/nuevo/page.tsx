import type { Metadata } from "next";
import { requirePermission } from "@/app/lib/session";
import { prisma } from "@/infrastructure/db/prisma";
import { AppHeader } from "@/ui/app-header";
import { CreateTicketForm } from "./create-ticket-form";

export const metadata: Metadata = { title: "Crear ticket" };

export default async function NewTicketPage() {
  const user = await requirePermission("load.create");
  const products = await prisma.product.findMany({
    where: { active: true, routeVersions: { some: { isCurrent: true } } },
    orderBy: { partNumber: "asc" },
    select: {
      partNumber: true,
      description: true,
      routeVersions: {
        where: { isCurrent: true },
        select: {
          steps: { orderBy: { sequence: "asc" }, select: { process: { select: { code: true } } } },
        },
      },
    },
  });
  return (
    <>
      <AppHeader user={user} />
      <main className="mx-auto flex w-full max-w-2xl flex-1 flex-col gap-4 p-4">
        <h1 className="text-2xl font-semibold">Crear ticket</h1>
        <p className="text-sm text-ink-2">
          Crea una carga nueva con la ruta vigente del número de parte y genera su ticket. La ruta
          queda congelada para esta carga.
        </p>
        <CreateTicketForm
          products={products.map((p) => ({
            partNumber: p.partNumber,
            description: p.description ?? "",
            route: p.routeVersions[0]?.steps.map((s) => s.process.code) ?? [],
          }))}
        />
      </main>
    </>
  );
}
