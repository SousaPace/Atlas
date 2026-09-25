import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getSessionUser } from "@/app/lib/session";
import { AtlasLogo } from "@/ui/brand";
import { LoginForm } from "./login-form";

export const metadata: Metadata = { title: "Iniciar sesión" };

export default async function LoginPage({ searchParams }: PageProps<"/login">) {
  if (await getSessionUser()) redirect("/");
  const { expired } = await searchParams;
  return (
    <main className="mx-auto flex w-full max-w-sm flex-1 flex-col justify-center gap-6 p-4">
      <div>
        {/* Card color matches the artwork's own #FEFEFE background (logo is not altered). */}
        <h1 className="flex justify-center rounded border border-line bg-[#fefefe] px-4 py-4">
          <AtlasLogo width={220} />
        </h1>
        <p className="mt-3 text-center text-sm text-ink-2">
          La sesión se cierra automáticamente al terminar tu turno.
        </p>
      </div>
      {expired && (
        <p className="rounded border-2 border-wait bg-wait-bg p-3 text-sm font-semibold text-wait">
          Tu sesión terminó. Inicia sesión para continuar.
        </p>
      )}
      <LoginForm />
    </main>
  );
}
