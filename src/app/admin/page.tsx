import type { Metadata } from "next";
import { getDashboard } from "@/application/queries/admin";
import { plantDateOf } from "@/domain/shifts";
import { getPlantTimeZone } from "@/infrastructure/config/shift-schedule";
import { prisma } from "@/infrastructure/db/prisma";
import { ActivityList } from "@/ui/activity-list";
import { formatMoney, formatQty } from "@/ui/format";
import { LoadTable } from "@/ui/load-table";
import { Pager, paginate } from "@/ui/pager";
import { Kpi, Section } from "@/ui/section";

export const metadata: Metadata = { title: "Admin" };

export default async function AdminDashboard({ searchParams }: PageProps<"/admin">) {
  const sp = await searchParams;
  const timeZone = await getPlantTimeZone(prisma);
  const now = new Date();
  const d = await getDashboard(prisma, now, timeZone);
  const today = plantDateOf(now, timeZone);
  const [prod, pre, wh] = d.stages;
  const totalValue = d.stages.reduce((a, s) => a + s.value, 0);
  const unpriced = d.stages.reduce((a, s) => a + s.unpricedPieces, 0);
  // "Próximas a almacén" can hold the whole plant's output of a day: 20 per page (?proximas=N).
  const near = paginate(d.nearWarehouse, sp.proximas);
  return (
    <>
      <div className="grid grid-cols-2 gap-2 md:grid-cols-3 xl:grid-cols-6">
        <Kpi label="En producción" value={formatQty(prod.pieces)} sub={`${prod.loads} cargas`} />
        <Kpi
          label="Por entrar a almacén"
          value={formatQty(pre.pieces)}
          sub={`${pre.loads} cargas`}
        />
        <Kpi label="Almacén" value={formatQty(wh.pieces)} sub={`${wh.loads} cargas`} />
        <Kpi
          label="Valor inventario"
          value={`$${formatMoney(totalValue)}`}
          sub={unpriced ? `incompleto: ${formatQty(unpriced)} pzs sin precio` : "a precio vigente"}
        />
        <Kpi
          label="Pérdidas hoy"
          value={formatQty(d.losses.todayPieces)}
          sub="piezas (conteo CC)"
          tone={d.losses.todayPieces ? "hold" : undefined}
        />
        <Kpi
          label="Pérdidas 7 días"
          value={formatQty(d.losses.weekPieces)}
          sub={
            d.losses.weekUnpriced
              ? `$${formatMoney(d.losses.weekValue)} + ${formatQty(d.losses.weekUnpriced)} pzs sin precio`
              : `$${formatMoney(d.losses.weekValue)} a precio de su fecha`
          }
          tone={d.losses.weekPieces ? "hold" : undefined}
        />
      </div>
      <div className="grid gap-3 xl:grid-cols-[1fr_26rem]">
        <div className="flex flex-col gap-3">
          {/* BR-55: the alert to Admin/Superadmin when a Cycle Counter does not find a load. */}
          {d.misplaced.length > 0 && (
            <Section title="Fuera de lugar" count={d.misplaced.length} tone="hold">
              <LoadTable
                rows={d.misplaced.map((m) => ({
                  ...m,
                  location: `Debía estar en ${m.expected}; está en ${m.reported}`,
                  updatedAt: m.reportedAt,
                }))}
              />
            </Section>
          )}
          <Section title="Retenidas (HOLD)" count={d.onHold.length} tone="hold">
            <LoadTable rows={d.onHold} empty="Ninguna carga en HOLD." />
          </Section>
          <Section title="Bloqueadas (aumento pendiente)" count={d.blocked.length} tone="hold">
            <LoadTable rows={d.blocked} empty="Ningún aumento pendiente." />
          </Section>
          <Section title="En retrabajo" count={d.rework.length} tone="warn">
            <LoadTable rows={d.rework} empty="Ninguna carga en retrabajo." />
          </Section>
          <Section title="Próximas a almacén" count={near.total} tone="wait">
            <LoadTable
              rows={near.rows}
              empty="Ninguna carga en el último proceso o por entrar a almacén."
            />
            <Pager slice={near} href="/admin" param="proximas" />
          </Section>
        </div>
        {/* On xl the panel is taken out of flow so the row height comes from the left column
            alone: it ends exactly where "Próximas a almacén" ends and scrolls inside. */}
        <div className="xl:relative">
          <Section
            title="Actividad reciente"
            className="xl:absolute xl:inset-0 xl:flex xl:flex-col"
            bodyClassName="max-h-[75vh] overflow-y-auto xl:max-h-none xl:min-h-0 xl:flex-1"
            actions={
              // Plain GET form: the browser downloads the file, no JavaScript needed.
              <form
                action="/api/export/actividad"
                className="flex items-center gap-1 text-xs"
                aria-label="Descargar actividad en Excel"
              >
                <input
                  type="date"
                  name="desde"
                  defaultValue={today}
                  max={today}
                  aria-label="Desde"
                  className="h-7 rounded-control border border-line-strong bg-panel px-1"
                />
                <input
                  type="date"
                  name="hasta"
                  defaultValue={today}
                  max={today}
                  aria-label="Hasta"
                  className="h-7 rounded-control border border-line-strong bg-panel px-1"
                />
                <button className="h-7 rounded bg-brand px-2 font-semibold text-brand-ink">
                  Excel
                </button>
              </form>
            }
          >
            <ActivityList items={d.recent} />
          </Section>
        </div>
      </div>
    </>
  );
}
