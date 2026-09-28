import type { Metadata } from "next";
import Link from "next/link";
import { listReturns } from "@/application/queries/operations";
import { requirePermission } from "@/app/lib/session";
import { prisma } from "@/infrastructure/db/prisma";
import { AppHeader } from "@/ui/app-header";
import { formatDateTime, formatQty } from "@/ui/format";
import { ReturnForm } from "./return-form";

export const metadata: Metadata = { title: "Devoluciones" };

const REASON = { RMA: "RMA", PHYSICAL_EXCHANGE: "Cambio físico", OTHER: "Otro" } as const;
const RES = {
  PENDING: "PENDIENTE",
  RESTOCK: "A inventario (vía pre-almacén)",
  SCRAP: "Scrap",
  REWORK: "Retrabajo",
} as const;

export default async function ReturnsPage() {
  const user = await requirePermission("return.register");
  const rows = await listReturns(prisma);
  return (
    <>
      <AppHeader user={user} />
      <main className="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-3 p-3">
        <h1 className="text-2xl font-black">DEVOLUCIONES</h1>
        <ReturnForm />
        <section className="rounded border border-line bg-panel">
          <h2 className="border-b border-line px-2 py-1.5 text-sm font-black uppercase">
            Recientes
          </h2>
          {rows.length === 0 && <p className="p-2 text-sm text-ink-3">Sin devoluciones.</p>}
          <ul className="divide-y divide-line text-sm">
            {rows.map((r) => (
              <li key={r.id} className="flex flex-wrap items-baseline gap-x-2 p-2">
                <Link
                  href={`/piso/carga/${r.returnLoadCode}`}
                  className="font-mono font-bold text-wait underline"
                >
                  {r.returnLoadCode}
                </Link>
                <span>
                  {formatQty(r.quantity)} pzs · {REASON[r.reason]} · de {r.originalCode} (
                  {r.shipmentNumber})
                </span>
                <span className={`font-bold ${r.resolution === "PENDING" ? "text-hold" : ""}`}>
                  {RES[r.resolution]}
                </span>
                <span className="text-xs text-ink-2">{formatDateTime(r.createdAt)}</span>
              </li>
            ))}
          </ul>
        </section>
      </main>
    </>
  );
}
