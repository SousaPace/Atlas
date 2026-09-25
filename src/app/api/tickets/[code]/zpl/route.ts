import { getTicketInfo } from "@/application/tickets";
import { getSessionUser, toActor } from "@/app/lib/session";
import { can } from "@/domain/permissions";
import { getConfig } from "@/infrastructure/config/system-config";
import { prisma } from "@/infrastructure/db/prisma";
import { buildTicketZpl } from "@/infrastructure/printing/zpl";

export const dynamic = "force-dynamic";

/** ZPL download for technicians / manual sending. Authorization checked server-side. */
export async function GET(_req: Request, ctx: RouteContext<"/api/tickets/[code]/zpl">) {
  const user = await getSessionUser();
  if (!user) return new Response("Sesión terminada", { status: 401 });
  if (!can(user.role, "ticket.print")) return new Response("Sin permiso", { status: 403 });
  const { code } = await ctx.params;
  const info = await getTicketInfo(prisma, code, toActor(user));
  if (!info) return new Response("Carga no encontrada", { status: 404 });
  const cfg = await getConfig(prisma, "printing");
  return new Response(buildTicketZpl(info, { dpi: cfg.dpi, darkness: cfg.darkness }), {
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Content-Disposition": `attachment; filename="${info.loadCode}.zpl"`,
      "Cache-Control": "no-store",
    },
  });
}
