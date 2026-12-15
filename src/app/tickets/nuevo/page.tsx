import type { Metadata } from "next";
import { requirePermission } from "@/app/lib/session";
import { getPlantTimeZone } from "@/infrastructure/config/shift-schedule";
import { directZebraLabel, getConfig } from "@/infrastructure/config/system-config";
import { prisma } from "@/infrastructure/db/prisma";
import { ticketCodeSvgs } from "@/infrastructure/printing/svg";
import { SAMPLE_LOAD_CODE } from "@/infrastructure/printing/ticket-layout";
import { formatDateTime } from "@/ui/format";
import { AppHeader } from "@/ui/app-header";
import { CreateTicketForm } from "./create-ticket-form";

export const metadata: Metadata = { title: "Crear ticket" };

export default async function NewTicketPage() {
  const user = await requirePermission("load.create");
  const products = await prisma.product.findMany({
    // Inactive products included: they no longer block a new load (OLY-013, user 2026-12-09).
    where: { routeVersions: { some: { isCurrent: true } } },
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
  // "Impreso por" in the preview: who is creating the load and the plant clock, exactly as
  // getTicketInfo prints them.
  const timeZone = await getPlantTimeZone(prisma);
  const printing = await getConfig(prisma, "printing");
  return (
    <>
      <AppHeader user={user} />
      <main className="mx-auto flex w-full max-w-2xl flex-1 flex-col gap-4 p-4 lg:max-w-5xl print:m-0 print:block print:p-0">
        <h1 className="text-2xl font-semibold print:hidden">Crear ticket</h1>
        <p className="text-sm text-ink-2 print:hidden">
          Crea una carga nueva con la ruta vigente del número de parte y genera su ticket. La ruta
          queda congelada para esta carga.
        </p>
        <CreateTicketForm
          products={products.map((p) => ({
            partNumber: p.partNumber,
            description: p.description ?? "",
            route: p.routeVersions[0]?.steps.map((s) => s.process.code) ?? [],
          }))}
          printer={{
            printedBy: user.displayName,
            initialPrintedAt: formatDateTime(new Date(), timeZone),
            timeZone,
          }}
          sampleCodes={ticketCodeSvgs(SAMPLE_LOAD_CODE)}
          // Same rule as the ticket page: the direct Zebra (network or USB) only when configured.
          printKind={directZebraLabel(printing) ? "zebra" : "browser"}
        />
      </main>
    </>
  );
}
