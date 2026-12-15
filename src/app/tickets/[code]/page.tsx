import type { Metadata } from "next";
import Link from "next/link";
import { getTicketInfo } from "@/application/tickets";
import { requirePermission, toActor } from "@/app/lib/session";
import { isDomainError } from "@/domain/errors";
import { directZebraLabel, getConfig } from "@/infrastructure/config/system-config";
import { prisma } from "@/infrastructure/db/prisma";
import { ticketCodeSvgs } from "@/infrastructure/printing/svg";
import { AppHeader } from "@/ui/app-header";
import { TicketLabel } from "@/ui/ticket-label";
import { PrintControls } from "./print-controls";

export const metadata: Metadata = { title: "Ticket" };

export default async function TicketPage({ params, searchParams }: PageProps<"/tickets/[code]">) {
  const user = await requirePermission("ticket.print");
  const { code } = await params;
  const { nueva } = await searchParams;
  let info: Awaited<ReturnType<typeof getTicketInfo>> = null;
  let denied: string | null = null;
  try {
    info = await getTicketInfo(prisma, decodeURIComponent(code), toActor(user));
  } catch (e) {
    if (!isDomainError(e)) throw e;
    denied = e.message; // BR-27 scope
  }
  const printing = await getConfig(prisma, "printing");

  return (
    <>
      <AppHeader user={user} />
      <main className="mx-auto flex w-full max-w-4xl flex-1 flex-col gap-4 p-4 print:m-0 print:block print:p-0">
        {denied ? (
          <p className="rounded-control border border-hold/30 bg-hold-bg p-4 font-semibold text-hold">
            {denied}
          </p>
        ) : !info ? (
          <p className="rounded-control border border-hold/30 bg-hold-bg p-4 font-semibold text-hold">
            No existe la carga “{decodeURIComponent(code)}”.
          </p>
        ) : (
          <PrintControls
            loadCode={info.loadCode}
            version={info.version}
            networkPrinter={directZebraLabel(printing)}
            alreadyPrinted={info.alreadyPrinted}
            label={<TicketLabel t={info} codes={ticketCodeSvgs(info.loadCode)} />}
            aside={
              <>
                {nueva && (
                  <p className="rounded-control border border-ok/30 bg-ok-bg p-3 text-lg font-semibold text-ok">
                    ✓ Carga {info.loadCode} creada. Imprime su ticket.
                  </p>
                )}
                <h1 className="font-mono text-2xl font-semibold">{info.loadCode}</h1>
                {info.alreadyPrinted && (
                  <p className="rounded-control border border-warn/30 bg-warn-bg p-2 text-sm font-semibold text-warn">
                    Este ticket ya se imprimió: la nueva impresión es una REIMPRESIÓN (mismo Load
                    ID, no crea otra carga) y requiere motivo.
                  </p>
                )}
              </>
            }
            footer={
              <>
                <a
                  href={`/api/tickets/${info.loadCode}/zpl`}
                  className="text-sm font-semibold text-wait underline"
                >
                  Descargar ZPL ({printing.dpi} dpi)
                </a>
                <Link href="/tickets/nuevo" className="text-sm font-semibold text-wait underline">
                  Crear otro ticket
                </Link>
                <p className="text-xs text-ink-3">
                  Formato 100 × 150 mm vertical (la Zebra 105SLPlus imprime máximo 104 mm de ancho).
                  En el diálogo de impresión elige la Zebra, escala 100 % y sin márgenes.
                </p>
              </>
            }
          />
        )}
      </main>
    </>
  );
}
