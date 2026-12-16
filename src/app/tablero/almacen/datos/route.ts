import type { NextRequest } from "next/server";
import { getWarehouseDisplay } from "@/application/queries/warehouse-display";
import { boardAccess } from "@/app/lib/kiosk";
import { prisma } from "@/infrastructure/db/prisma";

export const dynamic = "force-dynamic";

/**
 * Data of the warehouse TV display (BR-56), polled by the screen so it updates without reloading.
 * Same access as the page: a signed-in user with warehouse.boxes.view or the board token (?k=).
 * Read-only.
 */
export async function GET(req: NextRequest) {
  if (
    !(await boardAccess(req.nextUrl.searchParams.get("k") ?? undefined, "warehouse.boxes.view"))
  ) {
    return Response.json({ ok: false }, { status: 401, headers: { "Cache-Control": "no-store" } });
  }
  const data = await getWarehouseDisplay(prisma, new Date());
  return Response.json(data, { headers: { "Cache-Control": "no-store" } });
}
