import { resolveStatsScope } from "@/application/queries/stats/scope";
import { loadStatsExport, parseSections, statsBook } from "@/app/admin/estadisticas/export";
import { getSessionUser } from "@/app/lib/session";
import { can } from "@/domain/permissions";
import { plantDateOf, plantTimeZone } from "@/domain/shifts";
import { parseStatsFilters } from "@/domain/stats/filters";
import { getShiftHistory } from "@/infrastructure/config/shift-schedule";
import { prisma } from "@/infrastructure/db/prisma";
import { xlsxResponse } from "@/infrastructure/export/xlsx";

export const dynamic = "force-dynamic";

/** Same URL filters as /admin/estadisticas plus `s` (repeatable): the sections to include. */
export async function GET(req: Request) {
  const user = await getSessionUser();
  if (!user) return new Response("Sesión terminada", { status: 401 });
  if (!can(user.role, "stats.view")) return new Response("Sin permiso", { status: 403 });
  const sp = new URL(req.url).searchParams;
  const sections = parseSections(sp.getAll("s"));
  if (!sections.length) return new Response("Elige al menos una sección.", { status: 400 });
  const schedule = await getShiftHistory(prisma);
  const now = new Date();
  const filters = parseStatsFilters(
    Object.fromEntries(sp.entries()),
    plantDateOf(now, plantTimeZone(schedule)),
  );
  const scope = await resolveStatsScope(prisma, filters, schedule, now);
  const data = await loadStatsExport(prisma, sections, scope, schedule);
  return xlsxResponse(statsBook(filters, scope.unknown, sections, data, user.displayName, now));
}
