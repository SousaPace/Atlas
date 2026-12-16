import type { NextRequest } from "next/server";
import { getDockBoard } from "@/application/dock";
import { boardAccess } from "@/app/lib/kiosk";
import { SHIPPING_DOCKS } from "@/domain/shipping";
import { prisma } from "@/infrastructure/db/prisma";

export const dynamic = "force-dynamic";

/**
 * Data of a dock TV (BR-52), polled by the screen so it updates without reloading. Same access as
 * the page: a signed-in user with warehouse.boxes.view or the board token (?k=). Read-only.
 */
export async function GET(req: NextRequest, ctx: RouteContext<"/tablero/anden/[n]/datos">) {
  const { n } = await ctx.params;
  const dock = Number(n);
  const headers = { "Cache-Control": "no-store" };
  if (!Number.isInteger(dock) || dock < 1 || dock > SHIPPING_DOCKS) {
    return Response.json({ ok: false }, { status: 404, headers });
  }
  if (
    !(await boardAccess(req.nextUrl.searchParams.get("k") ?? undefined, "warehouse.boxes.view"))
  ) {
    return Response.json({ ok: false }, { status: 401, headers });
  }
  return Response.json(await getDockBoard(prisma, dock, new Date()), { headers });
}
