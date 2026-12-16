import { Eye } from "lucide-react";
import { requirePermission } from "@/app/lib/session";
import { unreadNewsCount } from "@/application/queries/news";
import { can, isReadOnlyRole } from "@/domain/permissions";
import { prisma } from "@/infrastructure/db/prisma";
import { AppHeader } from "@/ui/app-header";
import { Banner } from "@/ui/kit";
import { ContextNav } from "@/ui/nav";
import { ReadOnlyProvider } from "@/ui/read-only";
import { AdminSearch } from "./admin-search";

export default async function AdminLayout({ children }: LayoutProps<"/admin">) {
  const user = await requirePermission("admin.view");
  const readOnly = isReadOnlyRole(user.role);
  // BR-57: news for ADMIN/SUPERADMIN, with the unread count on the tab.
  const news = can(user.role, "news.view")
    ? await unreadNewsCount(prisma, user.userId, new Date())
    : null;
  return (
    <>
      <AppHeader user={user} />
      {/* contextual navigation of Admin: text tabs + the global load search */}
      <div className="flex flex-wrap items-stretch gap-x-4 gap-y-1 border-b border-line bg-panel px-3 sm:px-4 xl:px-5 print:hidden">
        <div className="h-11 min-w-0">
          <ContextNav
            label="Administración"
            tabs={[
              { href: "/admin", label: "Dashboard", icon: "dashboard", exact: true },
              { href: "/admin/inventario", label: "Inventario", icon: "inventario" },
              { href: "/admin/inventario-fisico", label: "Inventario físico", icon: "fisico" },
              { href: "/admin/estadisticas", label: "Estadísticas", icon: "estadisticas" },
              { href: "/admin/basurero", label: "Basurero", icon: "basurero" },
              ...(news !== null
                ? [
                    {
                      href: "/admin/noticias",
                      label: "Noticias",
                      icon: "noticias" as const,
                      badge: news,
                    },
                  ]
                : []),
            ]}
          />
        </div>
        <div className="ml-auto flex items-center py-1.5">
          <AdminSearch />
        </div>
      </div>
      {readOnly && (
        <Banner tone="info" icon={Eye} role="status" className="rounded-none print:hidden">
          Solo lectura: puedes consultar y descargar, no hacer cambios.
        </Banner>
      )}
      <main className="flex w-full flex-1 flex-col gap-3 p-3 sm:px-4 xl:px-5">
        <ReadOnlyProvider value={readOnly}>{children}</ReadOnlyProvider>
      </main>
    </>
  );
}
