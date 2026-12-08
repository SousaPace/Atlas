import { getReconciliation, type ReconciliationView } from "@/application/inventory";
import { getSessionUser, toActor } from "@/app/lib/session";
import { isDomainError } from "@/domain/errors";
import { can } from "@/domain/permissions";
import { prisma } from "@/infrastructure/db/prisma";
import { xlsxResponse } from "@/infrastructure/export/xlsx";
import { reconciliationExport } from "@/ui/exports";

export const dynamic = "force-dynamic";

export async function GET(_req: Request, ctx: RouteContext<"/api/export/inventario-fisico/[id]">) {
  const user = await getSessionUser();
  if (!user) return new Response("Sesión terminada", { status: 401 });
  if (!can(user.role, "admin.view")) return new Response("Sin permiso", { status: 403 });
  const { id } = await ctx.params;
  let view: ReconciliationView;
  try {
    view = await getReconciliation(prisma, toActor(user), id, null);
  } catch (e) {
    if (isDomainError(e)) return new Response(e.message, { status: 409 });
    throw e;
  }
  return xlsxResponse(reconciliationExport(view, user.displayName));
}
