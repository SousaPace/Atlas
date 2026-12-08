import { getActivityBetween } from "@/application/queries/admin";
import { getSessionUser } from "@/app/lib/session";
import { can } from "@/domain/permissions";
import { plantDateOf, plantTimeZone, zonedTimeToUtc } from "@/domain/shifts";
import { getShiftHistory } from "@/infrastructure/config/shift-schedule";
import { prisma } from "@/infrastructure/db/prisma";
import { xlsxResponse } from "@/infrastructure/export/xlsx";
import { activityExport } from "@/ui/exports";

export const dynamic = "force-dynamic";

const MAX_DAYS = 366;
const MAX_EVENTS = 200_000;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Plant-day range [desde, hasta] (inclusive, default: today), as on the dashboard feed. */
export async function GET(req: Request) {
  const user = await getSessionUser();
  if (!user) return new Response("Sesión terminada", { status: 401 });
  if (!can(user.role, "admin.view")) return new Response("Sin permiso", { status: 403 });
  const tz = plantTimeZone(await getShiftHistory(prisma));
  const today = plantDateOf(new Date(), tz);
  const sp = new URL(req.url).searchParams;
  let from = sp.get("desde") || today;
  let to = sp.get("hasta") || from;
  if (!DATE.test(from) || !DATE.test(to))
    return new Response("Fecha inválida (AAAA-MM-DD).", { status: 400 });
  if (from > to) [from, to] = [to, from];
  const start = (d: string, plusDays = 0) => {
    const [y, m, day] = d.split("-").map(Number);
    const civil = new Date(Date.UTC(y, m - 1, day + plusDays));
    return zonedTimeToUtc(
      civil.getUTCFullYear(),
      civil.getUTCMonth() + 1,
      civil.getUTCDate(),
      0,
      0,
      tz,
    );
  };
  const begin = start(from);
  const end = start(to, 1);
  if ((end.getTime() - begin.getTime()) / 86_400_000 > MAX_DAYS + 1)
    return new Response(`El periodo máximo es de ${MAX_DAYS} días.`, { status: 400 });
  const { items, truncated } = await getActivityBetween(prisma, begin, end, MAX_EVENTS);
  return xlsxResponse(activityExport(items, { from, to }, truncated, user.displayName));
}
