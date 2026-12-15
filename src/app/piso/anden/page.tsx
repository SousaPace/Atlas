import type { Metadata } from "next";
import { requirePermission } from "@/app/lib/session";
import { AppHeader } from "@/ui/app-header";
import { DockLoader } from "./dock-loader";

export const metadata: Metadata = { title: "Cargar camión" };

/** BR-52: forklift drivers scan each load as it goes onto the truck; the dock TV ticks it off. */
export default async function DockLoadPage() {
  const user = await requirePermission("shipment.load");
  return (
    <>
      <AppHeader user={user} />
      <main className="mx-auto flex w-full max-w-xl flex-1 flex-col gap-3 p-3">
        <h1 className="text-2xl font-semibold">Cargar camión</h1>
        <DockLoader />
      </main>
    </>
  );
}
