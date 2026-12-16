import { getInventory } from "@/application/queries/admin";
import { getSessionUser } from "@/app/lib/session";
import { can } from "@/domain/permissions";
import { prisma } from "@/infrastructure/db/prisma";
import { xlsxResponse } from "@/infrastructure/export/xlsx";
import { inventoryExport } from "@/ui/exports";

export const dynamic = "force-dynamic";

const STAGE_LABELS: Record<string, string> = {
  PRODUCTION: "Producción",
  PRE_WAREHOUSE: "Por entrar a almacén",
  WAREHOUSE: "Almacén",
};
const EXPORT_LIMIT = 100_000;

/** Same filters (and URL parameters) as /admin/inventario. */
export async function GET(req: Request) {
  const user = await getSessionUser();
  if (!user) return new Response("Sesión terminada", { status: 401 });
  if (!can(user.role, "admin.view")) return new Response("Sin permiso", { status: 403 });
  const sp = new URL(req.url).searchParams;
  const str = (k: string) => sp.get(k) || undefined;
  const filter = {
    stage: str("etapa"),
    partNumber: str("pn"),
    process: str("proceso"),
    includeClosed: sp.get("cerradas") === "1",
  };
  const inv = await getInventory(prisma, filter, EXPORT_LIMIT);
  const applied: [string, string][] = [];
  if (filter.stage) applied.push(["Etapa", STAGE_LABELS[filter.stage] ?? filter.stage]);
  if (filter.partNumber) applied.push(["Número de parte", filter.partNumber]);
  if (filter.process) applied.push(["Proceso actual", filter.process]);
  if (filter.includeClosed) applied.push(["Incluye", "vacías/cerradas"]);
  return xlsxResponse(inventoryExport(inv, applied, user.displayName));
}
