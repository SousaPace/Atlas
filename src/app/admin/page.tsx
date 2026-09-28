import type { Metadata } from "next";
import { getDashboard } from "@/application/queries/admin";
import { getPlantTimeZone } from "@/infrastructure/config/shift-schedule";
import { prisma } from "@/infrastructure/db/prisma";
import { ActivityList } from "@/ui/activity-list";
import { formatMoney, formatQty } from "@/ui/format";
import { LoadTable } from "@/ui/load-table";
import { Kpi, Section } from "@/ui/section";

export const metadata: Metadata = { title: "Admin" };

export default async function AdminDashboard() {
  const timeZone = await getPlantTimeZone(prisma);
  const d = await getDashboard(prisma, new Date(), timeZone);
  const [prod, pre, wh] = d.stages;
  const totalValue = d.stages.reduce((a, s) => a + s.value, 0);
  const unpriced = d.stages.reduce((a, s) => a + s.unpricedPieces, 0);
  return (
    <>
      <div className="grid grid-cols-2 gap-2 md:grid-cols-3 xl:grid-cols-6">
        <Kpi label="En producción" value={formatQty(prod.pieces)} sub={`${prod.loads} cargas`} />
        <Kpi label="Pre-almacén" value={formatQty(pre.pieces)} sub={`${pre.loads} cargas`} />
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
          <Section title="Retenidas (HOLD)" count={d.onHold.length} tone="hold">
            <LoadTable rows={d.onHold} empty="Ninguna carga en HOLD." />
          </Section>
          <Section title="Bloqueadas (aumento pendiente)" count={d.blocked.length} tone="hold">
            <LoadTable rows={d.blocked} empty="Ningún aumento pendiente." />
          </Section>
          <Section title="En retrabajo" count={d.rework.length} tone="warn">
            <LoadTable rows={d.rework} empty="Ninguna carga en retrabajo." />
          </Section>
          <Section title="Próximas a almacén" count={d.nearWarehouse.length} tone="wait">
            <LoadTable
              rows={d.nearWarehouse}
              empty="Ninguna carga en el último proceso o en pre-almacén."
            />
          </Section>
        </div>
        <div className="xl:sticky xl:top-2 xl:self-start">
          <Section title="Actividad reciente">
            <div className="max-h-[75vh] overflow-y-auto">
              <ActivityList items={d.recent} />
            </div>
          </Section>
        </div>
      </div>
    </>
  );
}
