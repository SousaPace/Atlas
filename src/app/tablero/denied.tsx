import Link from "next/link";

/** A board opened without a session that may see it and without a valid board link. */
export function BoardDenied() {
  return (
    <main className="flex h-dvh flex-col items-center justify-center gap-4 bg-surface p-6 text-center">
      <h1 className="text-3xl font-semibold text-ink">Este tablero necesita acceso</h1>
      <p className="max-w-xl text-lg text-ink-2">
        Ábrelo con el enlace del tablero (incluye su clave) o inicia sesión con un usuario que pueda
        verlo.
      </p>
      <Link href="/login" className="rounded bg-brand px-5 py-3 font-semibold text-brand-ink">
        Iniciar sesión
      </Link>
    </main>
  );
}
