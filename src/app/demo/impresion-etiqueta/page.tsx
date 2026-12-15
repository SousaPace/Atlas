import type { Metadata } from "next";
import { requirePermission } from "@/app/lib/session";
import { getPlantTimeZone } from "@/infrastructure/config/shift-schedule";
import { getConfig } from "@/infrastructure/config/system-config";
import { prisma } from "@/infrastructure/db/prisma";
import { ticketCodeSvgs } from "@/infrastructure/printing/svg";
import { SAMPLE_LOAD_CODE } from "@/infrastructure/printing/ticket-layout";
import { AppHeader } from "@/ui/app-header";
import { formatDateTime } from "@/ui/format";
import { PageHeader } from "@/ui/kit";
import { PrintDemo } from "./print-demo";

export const metadata: Metadata = { title: "Demo impresión de etiqueta" };

/**
 * OLY-011 phase A: isolated demo of the label print microinteraction. It records nothing, writes
 * nothing and sends nothing to any printer. To remove it, delete this folder (and, if phase B is
 * not approved, src/ui/label-print-slot.tsx).
 *
 * Demo data: SAMPLE_LOAD_CODE (LOAD-000000) can never exist (sequences start at 1); the part number is a real one
 * from the catalog when there is one; "Impreso por" is the signed-in user and the plant clock,
 * exactly as getTicketInfo prints them.
 */
export default async function PrintDemoPage() {
  const user = await requirePermission("ticket.print");
  const [product, printing, timeZone] = await Promise.all([
    prisma.product.findFirst({
      where: { active: true },
      orderBy: { partNumber: "asc" },
      select: { partNumber: true },
    }),
    getConfig(prisma, "printing"),
    getPlantTimeZone(prisma),
  ]);
  const loadCode = SAMPLE_LOAD_CODE;
  return (
    <>
      <AppHeader user={user} />
      <main className="mx-auto flex w-full max-w-5xl flex-1 flex-col gap-4 p-4">
        <PageHeader
          title="Demo: impresión de etiqueta"
          subtitle="Solo visual. No registra impresiones, no escribe en la base de datos y no envía nada a la Zebra."
        />
        <PrintDemo
          label={{
            loadCode,
            shopOrderNumber: "SO DEMO",
            partNumber: product?.partNumber ?? "DEMO",
            printedBy: user.displayName,
            printedAt: formatDateTime(new Date(), timeZone),
          }}
          codes={ticketCodeSvgs(loadCode)}
          // The demo simulates the network Zebra; a USB queue is direct ZPL too.
          config={{
            mode: printing.mode === "BROWSER" ? "BROWSER" : "NETWORK_ZPL",
            dpi: printing.dpi,
          }}
        />
      </main>
    </>
  );
}
