import type { Metadata } from "next";
import Image from "next/image";
import { redirect } from "next/navigation";
import { getSessionUser } from "@/app/lib/session";
import { AtlasBrandLockup } from "@/ui/brand";
import { Banner } from "@/ui/kit";
import { LoginForm } from "./login-form";

export const metadata: Metadata = { title: "Iniciar sesión" };

/**
 * Sign-in, the sibling of Argos's: a navy identity panel (Orion Castings, what ATLAS is for) and the
 * form on white. On phones the identity panel folds into a compact strip so the form stays on the
 * first screen.
 */
export default async function LoginPage({ searchParams }: PageProps<"/login">) {
  if (await getSessionUser()) redirect("/");
  const { expired } = await searchParams;
  return (
    <main className="flex flex-1 flex-col md:grid md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] lg:grid-cols-[55%_45%]">
      <section
        className="relative flex flex-col bg-brand px-5 py-4 text-brand-ink md:px-10 md:py-10 xl:px-12 xl:py-12"
        style={{
          // engineering-sheet grid, white at 4 %
          backgroundImage:
            "linear-gradient(rgb(255 255 255 / 0.04) 1px, transparent 1px), linear-gradient(90deg, rgb(255 255 255 / 0.04) 1px, transparent 1px)",
          backgroundSize: "36px 36px",
        }}
      >
        <Image
          src="/brand/orion-castings-light.png"
          alt="Orion Castings"
          width={552}
          height={122}
          priority
          unoptimized
          className="h-auto w-[112px] md:w-[168px]"
        />
        <div className="mt-auto hidden md:block">
          <h2 className="max-w-[34rem] text-3xl leading-tight font-semibold text-balance lg:text-[2.5rem]">
            Manufacturing Traceability.
          </h2>
          <p className="mt-3 max-w-[480px] text-base leading-relaxed text-brand-ink/75">
            Trazabilidad de cargas, inventario y movimientos de material, de la máquina al embarque.
          </p>
          <p className="mt-8 text-xs font-medium tracking-wide text-brand-ink/55 xl:mt-10">
            ATLAS · Trazabilidad e inventario
          </p>
        </div>
      </section>

      <section className="flex flex-1 flex-col bg-panel px-5 md:px-10">
        <div className="flex flex-1 items-center justify-center py-8">
          <div className="w-full max-w-[400px]">
            <h1 className="mb-7">
              <span className="sr-only">ATLAS by Orion Castings</span>
              <AtlasBrandLockup width={240} className="w-[220px] md:w-[240px]" />
            </h1>
            <h2 className="text-2xl leading-tight font-semibold text-ink">Iniciar sesión</h2>
            <p className="mt-1.5 mb-6 text-sm text-ink-3">
              La sesión se cierra automáticamente al terminar tu turno.
            </p>
            {expired && (
              <Banner tone="info" role="status" className="mb-4">
                Tu sesión terminó. Inicia sesión para continuar.
              </Banner>
            )}
            <LoginForm />
          </div>
        </div>
        <p className="pb-5 text-center text-xs text-ink-3">Orion Castings · Sistema interno</p>
      </section>
    </main>
  );
}
