import { LogOut } from "lucide-react";
import Link from "next/link";
import { logoutAction } from "@/app/login/actions";
import { can } from "@/domain/permissions";
import { ROLE_LABELS } from "@/domain/states";
import type { SessionUser } from "@/infrastructure/auth/sessions";
import { AtlasBrandLockup } from "./brand";
import { formatTime } from "./format";
import { UFrameNav, type NavTab } from "./nav";

/**
 * Top bar of every signed-in screen, the same frame as Argos's (U-Frame Navigation): white, 64 px
 * (62 px of white over a 2 px Argos Blue line). One vertical grid: the U tabs and the brand
 * divider span y = 17 → 45; the brand lockup sits from y = 14; the session block and Salir are
 * centered on the axis (y = 31). Always shows WHO is signed in and until when: shared floor
 * devices must make this obvious.
 */
export function AppHeader({ user }: { user: SessionUser }) {
  const tabs: NavTab[] = [
    can(user.role, "admin.view") && { href: "/admin", label: "Admin", icon: "admin" },
    { href: "/piso", label: "Piso", icon: "piso" },
    can(user.role, "load.create") && {
      href: "/tickets/nuevo",
      label: "Crear ticket",
      icon: "ticket",
      match: ["/tickets"],
    },
    can(user.role, "load.link") && { href: "/piso/enlace", label: "Enlazar", icon: "enlace" },
    can(user.role, "shipment.manage") && {
      href: "/embarques",
      label: "Embarques",
      icon: "embarques",
    },
    // FG/WIP warehouse: on once the cut-over from Argos happened (src/app/almacen/enabled.ts)
    process.env.ALMACEN_CAPTURA === "1" &&
      can(user.role, "warehouse.boxes.view") && {
        href: "/almacen",
        label: "Almacén",
        icon: "almacen",
      },
    can(user.role, "return.register") && {
      href: "/devoluciones",
      label: "Devoluciones",
      icon: "devoluciones",
    },
  ].filter((t): t is NavTab => Boolean(t));
  const role = ROLE_LABELS[user.role];
  return (
    <header className="sticky top-0 z-40 flex h-16 shrink-0 items-start gap-3 border-b-2 border-accent bg-panel px-3 sm:gap-4 sm:px-4 xl:px-5 print:hidden">
      <Link
        href="/"
        aria-label="ATLAS by Orion Castings, inicio"
        className="mt-[17px] shrink-0 rounded-[4px] focus-visible:outline-offset-4 sm:mt-[10px]"
      >
        {/* centered on the header axis (y = 31): 122 px wide → 29 px tall, 176 → 42 */}
        <AtlasBrandLockup width={176} className="w-[122px] sm:w-[176px]" />
      </Link>
      {/* brand | navigation: the divider spans exactly the U tabs' y = 17 → 45 */}
      <span aria-hidden className="mt-[17px] h-7 w-px shrink-0 bg-accent lg:-mr-1" />

      <UFrameNav tabs={tabs} />

      {/* session, centered on the axis (y = 31) */}
      <div className="mt-[13px] ml-auto flex h-9 min-w-0 items-center gap-3">
        <span className="min-w-0 text-right leading-tight">
          <span className="block truncate text-sm font-semibold text-ink">{user.displayName}</span>
          <span className="block truncate text-xs text-ink-3">
            hasta <span className="tabular">{formatTime(user.expiresAt)}</span>
            <span className="hidden sm:inline"> · {role}</span>
          </span>
        </span>
        <form action={logoutAction}>
          <button
            type="submit"
            title={`Salir (${user.displayName} · ${role})`}
            className="inline-flex h-9 items-center gap-1.5 rounded-[4px] bg-brand px-3 text-sm font-semibold text-brand-ink transition-colors duration-150 hover:bg-brand-dark motion-reduce:transition-none"
          >
            <LogOut size={16} aria-hidden />
            <span className="sr-only sm:not-sr-only">Salir</span>
          </button>
        </form>
      </div>
    </header>
  );
}
