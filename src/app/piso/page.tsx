import type { Metadata } from "next";
import { requireUser } from "@/app/lib/session";
import { AppHeader } from "@/ui/app-header";
import { ScanToLoad } from "./scan-to-load";

export const metadata: Metadata = { title: "Piso" };

export default async function FloorPage({ searchParams }: PageProps<"/piso">) {
  const user = await requireUser();
  const { denied } = await searchParams;
  return (
    <>
      <AppHeader user={user} />
      <main className="mx-auto flex w-full max-w-xl flex-1 flex-col gap-4 p-4">
        {denied && (
          <p className="rounded border-2 border-hold bg-hold-bg p-3 font-semibold text-hold">
            Tu rol no tiene acceso a esa pantalla.
          </p>
        )}
        <h1 className="text-3xl font-black">ESCANEAR CARGA</h1>
        <ScanToLoad hideLabel />
        <p className="text-sm text-ink-3">
          Escanea el QR o el código de barras del ticket, o escribe el número de carga y presiona
          IR.
        </p>
      </main>
    </>
  );
}
