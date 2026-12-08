import { getLoadDetail } from "@/application/queries/admin";
import { getSessionUser } from "@/app/lib/session";
import { can } from "@/domain/permissions";
import { prisma } from "@/infrastructure/db/prisma";
import { xlsxResponse } from "@/infrastructure/export/xlsx";
import { loadHistoryExport } from "@/ui/exports";

export const dynamic = "force-dynamic";

export async function GET(_req: Request, ctx: RouteContext<"/api/export/cargas/[code]/historial">) {
  const user = await getSessionUser();
  if (!user) return new Response("Sesión terminada", { status: 401 });
  if (!can(user.role, "admin.view")) return new Response("Sin permiso", { status: 403 });
  const { code } = await ctx.params;
  const d = await getLoadDetail(prisma, decodeURIComponent(code));
  if (!d) return new Response("Carga no encontrada", { status: 404 });
  return xlsxResponse(loadHistoryExport(d, user.displayName));
}
