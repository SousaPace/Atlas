import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getSessionUser } from "@/app/lib/session";
import { LoginForm } from "./login-form";

export const metadata: Metadata = { title: "Iniciar sesión" };

export default async function LoginPage({ searchParams }: PageProps<"/login">) {
  if (await getSessionUser()) redirect("/");
  const { expired } = await searchParams;
  return (
    <main className="mx-auto flex w-full max-w-sm flex-1 flex-col justify-center gap-6 p-4">
      <div>
        <h1 className="text-2xl font-black tracking-tight text-brand">TRAZABILIDAD</h1>
        <p className="text-sm text-ink-2">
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
