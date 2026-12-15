import { tokenMatches } from "@/application/configuration/admin-api";
import { warehouseContractV1 } from "@/application/warehouse";
import { prisma } from "@/infrastructure/db/prisma";

export const dynamic = "force-dynamic";

/**
 * Read contract v1 of the FG/WIP warehouse for Argos (agreed 2026-12-11, docs/WAREHOUSE.md).
 * Read-only. Auth = Bearer token whose sha256 matches ALMACEN_READ_TOKEN_SHA256 (only the hash
 * lives in Atlas); unset = closed.
 */
export async function GET(req: Request) {
  if (!tokenMatches(req.headers.get("authorization"), process.env.ALMACEN_READ_TOKEN_SHA256)) {
    return Response.json(
      { ok: false, error: { code: "UNAUTHENTICATED", message: "No autorizado." } },
      { status: 401 },
    );
  }
  const body = await warehouseContractV1(prisma, new Date());
  return Response.json(body, { headers: { "Cache-Control": "no-store" } });
}
