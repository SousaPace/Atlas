import Link from "next/link";
import { requirePermission } from "@/app/lib/session";
import { AppHeader } from "@/ui/app-header";
import { AdminSearch } from "./admin-search";

export default async function AdminLayout({ children }: LayoutProps<"/admin">) {
  const user = await requirePermission("admin.view");
  const link = "rounded px-2 py-1 text-sm font-semibold hover:bg-canvas";
  return (
    <>
      <AppHeader user={user} />
      <div className="flex flex-wrap items-center gap-2 border-b-2 border-ink bg-panel px-3 py-1.5 print:hidden">
        <nav className="flex gap-1">
          <Link href="/admin" className={link}>
            Dashboard
          </Link>
          <Link href="/admin/inventario" className={link}>
            Inventario
          </Link>
          <Link href="/admin/inventario-fisico" className={link}>
            Inventario físico
          </Link>
          <span className={`${link} cursor-not-allowed text-ink-3`} title="Fase 7">
            Estadísticas
          </span>
          <span className={`${link} cursor-not-allowed text-ink-3`} title="Fase 8">
            Configuración
          </span>
        </nav>
        <div className="ml-auto">
          <AdminSearch />
        </div>
      </div>
      <main className="flex w-full flex-1 flex-col gap-4 p-3">{children}</main>
    </>
  );
}
