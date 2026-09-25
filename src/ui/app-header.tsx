import Link from "next/link";
import { logoutAction } from "@/app/login/actions";
import { can } from "@/domain/permissions";
import { ROLE_LABELS } from "@/domain/states";
import type { SessionUser } from "@/infrastructure/auth/sessions";
import { AtlasMark } from "./brand";
import { formatTime } from "./format";

/**
 * Always shows WHO is signed in and until when: shared floor devices must make this obvious.
 * One compact row on phones; desktop-only links are hidden there.
 */
export function AppHeader({ user }: { user: SessionUser }) {
  return (
    <header className="flex h-12 items-center gap-3 bg-brand px-3 text-brand-ink print:hidden">
      <Link href="/" className="flex items-center gap-2" aria-label="ATLAS — inicio">
        <AtlasMark size={30} />
        <span className="hidden text-sm font-black tracking-[0.2em] sm:inline">ATLAS</span>
      </Link>
      <nav className="hidden gap-3 text-sm font-semibold md:flex">
        {can(user.role, "admin.view") && (
          <Link href="/admin" className="underline-offset-4 hover:underline">
            Admin
          </Link>
        )}
        <Link href="/piso" className="underline-offset-4 hover:underline">
          Piso
        </Link>
        {can(user.role, "load.create") && (
          <Link href="/tickets/nuevo" className="underline-offset-4 hover:underline">
            Crear ticket
          </Link>
        )}
        {can(user.role, "load.link") && (
          <Link href="/piso/enlace" className="underline-offset-4 hover:underline">
            Enlazar
          </Link>
        )}
        {can(user.role, "shipment.manage") && (
          <Link href="/embarques" className="underline-offset-4 hover:underline">
            Embarques
          </Link>
        )}
        {can(user.role, "return.register") && (
          <Link href="/devoluciones" className="underline-offset-4 hover:underline">
            Devoluciones
          </Link>
        )}
      </nav>
      <div className="ml-auto min-w-0 truncate text-right text-sm leading-tight">
        <span className="font-bold">{user.displayName}</span>
        <span className="opacity-80"> · hasta {formatTime(user.expiresAt)}</span>
        <span className="hidden opacity-80 sm:inline"> · {ROLE_LABELS[user.role]}</span>
      </div>
      <form action={logoutAction}>
        <button className="h-9 rounded border border-white/60 px-2 text-xs font-bold hover:bg-white/10">
          Salir
        </button>
      </form>
    </header>
  );
}
