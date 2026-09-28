import Link from "next/link";
import type { CurrentInventory, InventoryEvolution } from "@/application/queries/stats/inventory";
import type { LossStats } from "@/application/queries/stats/losses";
import type { PhysicalStats } from "@/application/queries/stats/physical";
import type { ProcessStats } from "@/application/queries/stats/processes";
import type { ProductionStats } from "@/application/queries/stats/production";
import type { QualityStats } from "@/application/queries/stats/quality";
import type { ShipmentStats } from "@/application/queries/stats/shipments";
import type { StatsSummary } from "@/application/queries/stats/summary";
import type { UserStats } from "@/application/queries/stats/users";
import { displayLoadCode } from "@/domain/ids";
import { ROLE_LABELS } from "@/domain/states";
import type { Bucket } from "@/domain/stats/filters";
import { TimeChart } from "@/ui/charts";
import { formatMinutes, formatMoney, formatQty } from "@/ui/format";
import { Kpi, Section } from "@/ui/section";
import { BarList, ChartTable, StatTable } from "@/ui/stats";

const q = formatQty;
const money = (n: number) => `$${formatMoney(n)}`;
const pctText = (n: number | null) => (n === null ? "—" : `${n.toLocaleString("es-MX")} %`);
const mins = (n: number | null) => (n === null ? "—" : formatMinutes(Math.round(n)));
const hours = (n: number | null) => (n === null ? "—" : `${n.toLocaleString("es-MX")} h`);
const loadLink = (code: string, revision = 0) => (
  <Link
    href={`/admin/cargas/${code}`}
    className="font-mono font-bold text-wait underline-offset-2 hover:underline"
  >
    {displayLoadCode(code, revision)}
  </Link>
);
const cats = (buckets: Pick<Bucket, "key" | "label" | "partial">[]) =>
  buckets.map((b) => ({ key: b.key, label: b.label, partial: b.partial }));

const HOLD_RESOLUTION: Record<string, string> = {
  OPEN: "Abierto",
  RELEASED: "Liberado",
  SCRAP: "Resuelto a scrap",
  RETURN_RESTOCK: "Devolución a inventario",
  RETURN_REWORK: "Devolución a retrabajo",
};
const RETURN_REASON: Record<string, string> = {
  RMA: "RMA",
  PHYSICAL_EXCHANGE: "Intercambio físico",
  OTHER: "Otro",
};
const RETURN_RESOLUTION: Record<string, string> = {
  PENDING: "Pendiente",
  SCRAP: "Scrap",
  RESTOCK: "A inventario (vía RCV)",
  REWORK: "Retrabajo",
};

const grid = "grid grid-cols-2 gap-2 md:grid-cols-3 xl:grid-cols-6";
const two = "grid gap-3 xl:grid-cols-2";

// ───────────────────────── Executive summary ─────────────────────────

export function SummaryTiles({ s }: { s: StatsSummary }) {
  const t = s.production.target;
  return (
    <div className="grid grid-cols-2 gap-2 md:grid-cols-4 2xl:grid-cols-8">
      <Kpi
        label="Producción"
        value={`${q(s.production.pieces)} pzs`}
        sub={
          t.kind === "OK"
            ? `Meta ${pctText(t.pct)} (${q(t.produced)} / ${q(t.target)})${t.composite ? " · compuesta" : ""}`
            : "Sin meta aplicable"
        }
      />
      <Kpi
        label="Inventario actual"
        value={`${q(s.inventory.pieces)} pzs`}
        sub={`${money(s.inventory.value)} a precio de hoy`}
      />
      <Kpi
        label="Pérdidas"
        value={`${q(s.losses.countPieces + s.losses.scrapPieces)} pzs`}
        sub={`conteo ${q(s.losses.countPieces)} · scrap ${q(s.losses.scrapPieces)} · ${money(s.losses.value)}`}
        tone={s.losses.countPieces + s.losses.scrapPieces ? "hold" : undefined}
      />
      <Kpi
        label="HOLD activos"
        value={q(s.holds.active)}
        sub={`${q(s.holds.created)} creados en el periodo`}
        tone={s.holds.active ? "hold" : undefined}
      />
      <Kpi
        label="Aprobación RCV"
        value={pctText(s.rcv.approvalPct)}
        sub={`${q(s.rcv.reviews)} revisiones`}
      />
      <Kpi
        label="Embarcado"
        value={`${q(s.shipments.pieces)} pzs`}
        sub={`${money(s.shipments.value)} precio congelado`}
      />
      <Kpi
        label="Precisión inventario"
        value={s.physical ? pctText(s.physical.accuracy) : "—"}
        sub={
          s.physical
            ? `${s.physical.campaigns} campaña(s) cerrada(s)`
            : "Sin campañas cerradas en el periodo"
        }
      />
      <Kpi
        label="Validaciones"
        value={pctText(s.validations.pct)}
        sub={`${q(s.validations.pending)} pendientes`}
      />
    </div>
  );
}

// ───────────────────────── Producción ─────────────────────────

export function ProductionTab({ d, buckets }: { d: ProductionStats; buckets: Bucket[] }) {
  const t = d.target;
  const hasTarget = d.series.some((x) => x.target !== null);
  return (
    <>
      <div className={grid}>
        <Kpi
          label="Piezas producidas"
          value={q(d.totals.pieces)}
          sub={`${q(d.totals.loads)} cargas a almacén`}
        />
        <Kpi
          label="Cumplimiento de meta"
          value={t.kind === "OK" ? pctText(t.pct) : "—"}
          sub={
            t.kind === "OK"
              ? `${q(t.produced)} de ${q(t.target)} pzs${t.composite ? " · meta compuesta (suma de metas específicas)" : ""}`
              : t.reason
          }
        />
        <Kpi
          label="Valor producido"
          value={money(d.totals.value)}
          sub="precio de la fecha de entrada"
        />
      </div>
      <Section title="Tendencia de producción">
        <TimeChart
          categories={cats(buckets)}
          series={[
            { id: "p", label: "Producción", slot: 1, values: d.series.map((x) => x.pieces) },
          ]}
          reference={
            hasTarget ? { label: "Meta", values: d.series.map((x) => x.target) } : undefined
          }
          mode="columns"
          unit="pzs"
          ariaLabel="Piezas que entraron a almacén por periodo, contra la meta"
        />
        <ChartTable>
          <StatTable
            rows={d.series}
            rowKey={(r) => r.key}
            columns={[
              { header: "Periodo", cell: (r) => `${r.label}${r.partial ? " (parcial)" : ""}` },
              { header: "Piezas", cell: (r) => q(r.pieces), align: "right" },
              {
                header: "Meta",
                cell: (r) => (r.target === null ? "—" : q(r.target)),
                align: "right",
              },
            ]}
          />
        </ChartTable>
      </Section>
      <div className={two}>
        <Section title="Producción por número de parte" count={d.byPn.length}>
          <BarList
            rows={d.byPn.map((p) => ({
              key: p.pn,
              label: `${p.pn} · ${p.description}`,
              value: p.pieces,
              sub: `${p.loads} cargas`,
            }))}
          />
        </Section>
        <Section title="Producción por proceso (pasos completados)">
          <StatTable
            rows={d.byProcess}
            rowKey={(r) => r.code}
            columns={[
              { header: "Proceso", cell: (r) => `${r.code} ${r.name}` },
              { header: "Piezas", cell: (r) => q(r.pieces), align: "right" },
              { header: "De retrabajo", cell: (r) => q(r.reworkPieces), align: "right" },
              { header: "Pasos", cell: (r) => q(r.steps), align: "right" },
              {
                header: "Meta",
                cell: (r) => (r.target === null ? "—" : q(r.target)),
                align: "right",
              },
              { header: "Cumplimiento", cell: (r) => pctText(r.pct), align: "right" },
            ]}
          />
        </Section>
      </div>
    </>
  );
}

// ───────────────────────── Inventario ─────────────────────────

export function InventoryTab({ cur, evo }: { cur: CurrentInventory; evo: InventoryEvolution }) {
  return (
    <>
      <div className={grid}>
        <Kpi
          label="Inventario total"
          value={`${q(cur.totals.pieces)} pzs`}
          sub={`${q(cur.totals.loads)} cargas`}
        />
        {cur.byStage.map((s) => (
          <Kpi
            key={s.stage}
            label={s.label}
            value={`${q(s.pieces)} pzs`}
            sub={`${q(s.loads)} cargas · ${money(s.value)}`}
          />
        ))}
        <Kpi label="Valor del inventario" value={money(cur.totals.value)} sub="a precio de hoy" />
      </div>
      <Section title="Evolución histórica del inventario (al cierre de cada periodo)">
        <TimeChart
          categories={evo.map((p) => ({ key: p.key, label: p.label }))}
          series={[
            { id: "prod", label: "Producción", slot: 1, values: evo.map((p) => p.PRODUCTION) },
            { id: "pre", label: "Pre-almacén", slot: 2, values: evo.map((p) => p.PRE_WAREHOUSE) },
            { id: "wh", label: "Almacén", slot: 3, values: evo.map((p) => p.WAREHOUSE) },
          ]}
          mode="lines"
          unit="pzs"
          ariaLabel="Piezas en producción, pre-almacén y almacén al cierre de cada periodo"
        />
        <ChartTable>
          <StatTable
            rows={evo}
            rowKey={(r) => r.key}
            columns={[
              { header: "Periodo", cell: (r) => r.label },
              { header: "Producción", cell: (r) => q(r.PRODUCTION), align: "right" },
              { header: "Pre-almacén", cell: (r) => q(r.PRE_WAREHOUSE), align: "right" },
              { header: "Almacén", cell: (r) => q(r.WAREHOUSE), align: "right" },
              { header: "Total", cell: (r) => q(r.pieces), align: "right" },
              { header: "Valor", cell: (r) => money(r.value), align: "right" },
            ]}
          />
        </ChartTable>
      </Section>
      <div className={two}>
        <Section title="Inventario por número de parte" count={cur.byPn.length}>
          <StatTable
            rows={cur.byPn}
            rowKey={(r) => r.pn}
            empty="Sin inventario."
            columns={[
              { header: "PN", cell: (r) => <span className="font-mono">{r.pn}</span> },
              { header: "Producción", cell: (r) => q(r.PRODUCTION), align: "right" },
              { header: "Pre-almacén", cell: (r) => q(r.PRE_WAREHOUSE), align: "right" },
              { header: "Almacén", cell: (r) => q(r.WAREHOUSE), align: "right" },
              { header: "Total", cell: (r) => <b>{q(r.pieces)}</b>, align: "right" },
              { header: "Valor", cell: (r) => money(r.value), align: "right" },
            ]}
          />
        </Section>
        <Section title="Inventario por proceso (WIP en producción)">
          <BarList
            empty="Sin material en producción."
            rows={cur.byProcess.map((p) => ({
              key: p.code,
              label: `${p.code} ${p.name}`,
              value: p.pieces,
              sub: `${p.loads} cargas`,
            }))}
          />
        </Section>
      </div>
    </>
  );
}

// ───────────────────────── Pérdidas ─────────────────────────

export function LossesTab({ d, buckets }: { d: LossStats; buckets: Bucket[] }) {
  const split = [
    {
      header: "Pérdida conteo",
      cell: (r: { countPieces: number }) => q(r.countPieces),
      align: "right" as const,
    },
    {
      header: "Scrap",
      cell: (r: { scrapPieces: number }) => q(r.scrapPieces),
      align: "right" as const,
    },
    {
      header: "Valor",
      cell: (r: { countValue: number; scrapValue: number }) => money(r.countValue + r.scrapValue),
      align: "right" as const,
    },
  ];
  return (
    <>
      <div className={grid}>
        <Kpi
          label="Piezas perdidas (conteo)"
          value={q(d.totals.countPieces)}
          sub={`${d.events.count} registros · ${money(d.totals.countValue)}`}
          tone={d.totals.countPieces ? "hold" : undefined}
        />
        <Kpi
          label="Scrap"
          value={q(d.totals.scrapPieces)}
          sub={`${d.events.scrap} registros · ${money(d.totals.scrapValue)}`}
          tone={d.totals.scrapPieces ? "hold" : undefined}
        />
        <Kpi
          label="Valor perdido total"
          value={money(d.totals.countValue + d.totals.scrapValue)}
          sub="precio vigente en la fecha de cada evento"
        />
        <Kpi
          label="Aumentos aprobados"
          value={q(d.increases.pieces)}
          sub={`${d.increases.count} aprobaciones (no se restan)`}
        />
      </div>
      <Section title="Pérdidas por periodo">
        <TimeChart
          categories={cats(buckets)}
          series={[
            {
              id: "c",
              label: "Pérdida de conteo",
              slot: 1,
              values: d.series.map((x) => x.countPieces),
            },
            { id: "s", label: "Scrap", slot: 2, values: d.series.map((x) => x.scrapPieces) },
          ]}
          mode="stacked"
          unit="pzs"
          ariaLabel="Piezas perdidas por conteo y scrap por periodo"
        />
        <ChartTable>
          <StatTable
            rows={d.series}
            rowKey={(r) => r.key}
            columns={[
              { header: "Periodo", cell: (r) => r.label },
              { header: "Pérdida conteo", cell: (r) => q(r.countPieces), align: "right" },
              { header: "Scrap", cell: (r) => q(r.scrapPieces), align: "right" },
            ]}
          />
        </ChartTable>
      </Section>
      <div className={two}>
        <Section title="Por número de parte">
          <StatTable
            rows={d.byPn}
            rowKey={(r) => r.key}
            columns={[
              { header: "PN", cell: (r) => <span className="font-mono">{r.key}</span> },
              ...split,
            ]}
          />
        </Section>
        <Section title="Por proceso">
          <StatTable
            rows={d.byProcess}
            rowKey={(r) => r.key}
            columns={[{ header: "Proceso / lugar", cell: (r) => r.key }, ...split]}
          />
        </Section>
        <Section title="Por carga (top 25)">
          <StatTable
            rows={d.byLoad}
            rowKey={(r) => r.key}
            columns={[{ header: "Carga", cell: (r) => loadLink(r.key) }, ...split]}
          />
        </Section>
        <Section title="Motivos">
          <div className="grid gap-2 md:grid-cols-2">
            <div>
              <h3 className="px-2 pt-1 text-xs font-bold uppercase text-ink-2">
                Pérdida de conteo
              </h3>
              <BarList
                rows={d.countReasons.map((r) => ({
                  key: r.label,
                  label: r.label,
                  value: r.pieces,
                  sub: `${r.count} reg.`,
                }))}
              />
            </div>
            <div>
              <h3 className="px-2 pt-1 text-xs font-bold uppercase text-ink-2">Scrap</h3>
              <BarList
                rows={d.scrapReasons.map((r) => ({
                  key: r.label,
                  label: r.label,
                  value: r.pieces,
                  sub: `${r.count} reg.`,
                }))}
              />
            </div>
          </div>
        </Section>
      </div>
    </>
  );
}

// ───────────────────────── Procesos ─────────────────────────

export function ProcessesTab({ d }: { d: ProcessStats }) {
  return (
    <>
      <div className={grid}>
        <Kpi label="Pasos completados" value={q(d.totals.steps)} />
        <Kpi
          label="Tiempo promedio por paso"
          value={mins(d.totals.avgMinutes)}
          sub="llegada → completado"
        />
        <Kpi
          label="Pasos sobre la meta"
          value={pctText(d.totals.overTargetPct)}
          tone={d.totals.overTargetPct ? "hold" : undefined}
        />
        <Kpi
          label="Tiempo total de carga"
          value={d.leadTime.notApplicable ? "—" : mins(d.leadTime.avgMinutes)}
          sub={
            d.leadTime.notApplicable
              ? "no aplica con filtro de proceso"
              : `mediana ${mins(d.leadTime.medianMinutes)} · ${d.leadTime.loads} cargas`
          }
        />
        <Kpi
          label="WIP (cargas)"
          value={q(d.wip.reduce((a, w) => a + w.loads, 0))}
          sub={`${q(d.wip.reduce((a, w) => a + w.pieces, 0))} pzs en proceso`}
        />
        <Kpi
          label="Cargas detenidas"
          value={q(d.stopped.length)}
          sub="ahora (BR-34)"
          tone={d.stopped.length ? "hold" : undefined}
        />
      </div>
      <div className={two}>
        <Section title="Tiempo real vs objetivo por proceso">
          <StatTable
            rows={d.byProcess}
            rowKey={(r) => r.code}
            columns={[
              { header: "Proceso", cell: (r) => `${r.code} ${r.name}` },
              { header: "Pasos", cell: (r) => q(r.steps), align: "right" },
              { header: "Promedio", cell: (r) => mins(r.avgMinutes), align: "right" },
              { header: "Mediana", cell: (r) => mins(r.medianMinutes), align: "right" },
              { header: "Meta", cell: (r) => mins(r.targetMinutes), align: "right" },
              { header: "Sobre meta", cell: (r) => pctText(r.overTargetPct), align: "right" },
            ]}
          />
        </Section>
        <Section title="Procesos con mayor retraso" tone="warn">
          <BarList
            empty="Ningún paso excedió su meta."
            format={(n) => `${n.toLocaleString("es-MX")} %`}
            max={100}
            rows={d.delays.map((p) => ({
              key: p.code,
              label: `${p.code} ${p.name}`,
              value: p.overTargetPct ?? 0,
              sub: `${p.overTarget} pasos · +${mins(p.avgExcessMinutes)} prom.`,
            }))}
          />
        </Section>
        <Section title="WIP y cargas por proceso (ahora)">
          <StatTable
            rows={d.wip}
            rowKey={(r) => r.code}
            empty="Sin material en producción."
            columns={[
              { header: "Proceso", cell: (r) => `${r.code} ${r.name}` },
              { header: "Cargas", cell: (r) => q(r.loads), align: "right" },
              { header: "Piezas", cell: (r) => q(r.pieces), align: "right" },
              { header: "Esperando mover", cell: (r) => q(r.waiting), align: "right" },
              { header: "Detenidas", cell: (r) => q(r.stopped), align: "right" },
            ]}
          />
        </Section>
        <Section title="Cargas detenidas (ahora)" count={d.stopped.length} tone="hold">
          <StatTable
            rows={d.stopped}
            rowKey={(r) => r.code}
            empty="Ninguna carga detenida."
            columns={[
              { header: "Carga", cell: (r) => loadLink(r.code, r.revision) },
              { header: "PN", cell: (r) => r.pn },
              { header: "Proceso", cell: (r) => r.process },
              {
                header: "Tiempo aquí",
                cell: (r) => `${mins(r.minutesHere)}${r.target ? ` / ${mins(r.target)}` : ""}`,
                align: "right",
              },
              { header: "Motivo", cell: (r) => r.reasons.join(" · ") },
            ]}
          />
        </Section>
      </div>
    </>
  );
}

// ───────────────────────── Calidad ─────────────────────────

export function QualityTab({ d }: { d: QualityStats }) {
  const { holds, reworks, rcv } = d;
  const tally = (rows: { key: string; count: number; pieces: number }[]) => (
    <StatTable
      rows={rows}
      rowKey={(r) => r.key}
      columns={[
        { header: "", cell: (r) => r.key },
        { header: "Retrabajos", cell: (r) => q(r.count), align: "right" },
        { header: "Piezas", cell: (r) => q(r.pieces), align: "right" },
      ]}
    />
  );
  return (
    <>
      <h2 className="text-sm font-black uppercase tracking-wide text-ink-2">HOLD</h2>
      <div className={grid}>
        <Kpi
          label="HOLD activos"
          value={q(holds.active.length)}
          sub="ahora"
          tone={holds.active.length ? "hold" : undefined}
        />
        <Kpi label="HOLD creados" value={q(holds.created)} sub="en el periodo" />
        <Kpi
          label="Tiempo promedio en HOLD"
          value={hours(holds.released.avgHours)}
          sub={`${holds.released.count} liberados · máx ${hours(holds.released.maxHours)}`}
        />
      </div>
      <div className={two}>
        <Section title="Motivos más frecuentes">
          <BarList
            rows={holds.reasons.map((r) => ({
              key: r.label,
              label: r.label,
              value: r.count,
              sub: `${q(r.pieces)} pzs`,
            }))}
          />
        </Section>
        <Section title="Dónde se generan los HOLD">
          <BarList
            rows={holds.byPlace.map((r) => ({ key: r.place, label: r.place, value: r.count }))}
          />
          <p className="px-2 pb-1 text-xs text-ink-2">
            Resolución:{" "}
            {holds.byResolution
              .map((r) => `${HOLD_RESOLUTION[r.resolution] ?? r.resolution} ${r.count}`)
              .join(" · ") || "—"}
          </p>
        </Section>
      </div>
      <Section title="HOLD activos" count={holds.active.length} tone="hold">
        <StatTable
          rows={holds.active}
          rowKey={(r) => `${r.code}-${r.reason}-${r.hours}`}
          empty="Ningún HOLD abierto."
          columns={[
            { header: "Carga", cell: (r) => loadLink(r.code, r.revision) },
            { header: "PN", cell: (r) => r.pn },
            { header: "Dónde", cell: (r) => r.place },
            { header: "Motivo", cell: (r) => r.reason },
            { header: "Piezas", cell: (r) => q(r.quantity), align: "right" },
            { header: "Horas en HOLD", cell: (r) => hours(r.hours), align: "right" },
          ]}
        />
      </Section>

      <h2 className="mt-2 text-sm font-black uppercase tracking-wide text-ink-2">Retrabajo</h2>
      <div className={grid}>
        <Kpi
          label="Retrabajos"
          value={q(reworks.count)}
          sub={`${reworks.partial} parciales · ${reworks.administrative} administrativos`}
        />
        <Kpi label="Piezas a retrabajo" value={q(reworks.pieces)} />
        <Kpi
          label="% de producción a retrabajo"
          value={pctText(reworks.pctOfProduction)}
          sub={
            reworks.produced === null
              ? "no aplica con filtro de proceso"
              : `sobre ${q(reworks.produced)} pzs producidas (BR-35)`
          }
        />
      </div>
      <div className={two}>
        <Section title="Retrabajo por número de parte">{tally(reworks.byPn)}</Section>
        <Section title="Retrabajo por proceso al que regresa">
          {tally(reworks.byReturnProcess)}
        </Section>
        <Section title="Dónde se detectó">{tally(reworks.byDetectedAt)}</Section>
        <Section title="Motivos de retrabajo">
          <BarList
            rows={reworks.reasons.map((r) => ({
              key: r.label,
              label: r.label,
              value: r.pieces,
              sub: `${r.count} reg.`,
            }))}
          />
        </Section>
      </div>

      <h2 className="mt-2 text-sm font-black uppercase tracking-wide text-ink-2">RCV</h2>
      {rcv.notApplicable && (
        <p className="text-xs text-ink-2">
          RCV ocurre en pre-almacén: el filtro de proceso no aplica.
        </p>
      )}
      <div className={grid}>
        <Kpi label="Aprobaciones" value={q(rcv.approved)} />
        <Kpi label="Rechazos" value={q(rcv.rejected)} tone={rcv.rejected ? "hold" : undefined} />
        <Kpi
          label="% de aprobación"
          value={pctText(rcv.approvalPct)}
          sub={`${q(rcv.reviews)} revisiones`}
        />
      </div>
      <Section title="Principales motivos de rechazo RCV">
        <BarList
          rows={rcv.rejectReasons.map((r) => ({ key: r.label, label: r.label, value: r.count }))}
          empty="Sin rechazos en el periodo."
        />
      </Section>
    </>
  );
}

// ───────────────────────── Embarques ─────────────────────────

export function ShipmentsTab({ d, buckets }: { d: ShipmentStats; buckets: Bucket[] }) {
  return (
    <>
      <div className={grid}>
        <Kpi
          label="Piezas embarcadas"
          value={q(d.totals.pieces)}
          sub={`${q(d.totals.shipments)} embarques`}
        />
        <Kpi
          label="Valor embarcado"
          value={money(d.totals.value)}
          sub="precio congelado del embarque"
        />
        <Kpi
          label="Producción del periodo"
          value={q(d.totals.produced)}
          sub="entradas a almacén (BR-32)"
        />
        <Kpi label="Stock en almacén" value={q(d.totals.warehouseStock)} sub="ahora" />
        <Kpi
          label="Devoluciones"
          value={q(d.returns.pieces)}
          sub={`${d.returns.count} registros`}
          tone={d.returns.pieces ? "hold" : undefined}
        />
        <Kpi label="Valor devuelto" value={money(d.returns.value)} sub="precio del embarque" />
      </div>
      <Section title="Producción vs embarques">
        <TimeChart
          categories={cats(buckets)}
          series={[
            { id: "p", label: "Producción", slot: 1, values: d.series.map((x) => x.produced) },
            { id: "e", label: "Embarcado", slot: 2, values: d.series.map((x) => x.shipped) },
          ]}
          mode="columns"
          unit="pzs"
          ariaLabel="Piezas producidas y embarcadas por periodo"
        />
        <ChartTable>
          <StatTable
            rows={d.series}
            rowKey={(r) => r.key}
            columns={[
              { header: "Periodo", cell: (r) => r.label },
              { header: "Producción", cell: (r) => q(r.produced), align: "right" },
              { header: "Embarcado", cell: (r) => q(r.shipped), align: "right" },
              { header: "Embarques", cell: (r) => q(r.shipments), align: "right" },
            ]}
          />
        </ChartTable>
      </Section>
      <div className={two}>
        <Section title="Vendido vs stock por número de parte">
          <StatTable
            rows={d.byPn}
            rowKey={(r) => r.pn}
            columns={[
              { header: "PN", cell: (r) => <span className="font-mono">{r.pn}</span> },
              { header: "Embarcado", cell: (r) => q(r.shipped), align: "right" },
              { header: "Valor", cell: (r) => money(r.value), align: "right" },
              { header: "Stock almacén", cell: (r) => q(r.stock), align: "right" },
            ]}
          />
        </Section>
        <Section title="Devoluciones">
          <div className="grid gap-2 md:grid-cols-2">
            <div>
              <h3 className="px-2 pt-1 text-xs font-bold uppercase text-ink-2">Por motivo</h3>
              <BarList
                rows={d.returns.byReason.map((r) => ({
                  key: r.key,
                  label: RETURN_REASON[r.key] ?? r.key,
                  value: r.count,
                }))}
                empty="Sin devoluciones."
              />
            </div>
            <div>
              <h3 className="px-2 pt-1 text-xs font-bold uppercase text-ink-2">Por disposición</h3>
              <BarList
                rows={d.returns.byResolution.map((r) => ({
                  key: r.key,
                  label: RETURN_RESOLUTION[r.key] ?? r.key,
                  value: r.count,
                }))}
                empty="Sin devoluciones."
              />
            </div>
          </div>
        </Section>
      </div>
    </>
  );
}

// ───────────────────────── Inventario físico ─────────────────────────

export function PhysicalTab({ d }: { d: PhysicalStats }) {
  const t = d.total;
  return (
    <>
      <div className={grid}>
        <Kpi
          label="Inventory Accuracy"
          value={t ? pctText(t.accuracy) : "—"}
          sub={`${d.campaigns.length} campaña(s) cerrada(s)`}
        />
        <Kpi
          label="Diferencia sistema vs físico"
          value={t ? `${t.netDiffPieces > 0 ? "+" : ""}${q(t.netDiffPieces)} pzs` : "—"}
          sub={t ? `${money(t.netDiffValue)} al precio del corte` : undefined}
        />
        <Kpi
          label="Faltantes"
          value={t ? q(t.missingPieces) : "—"}
          sub={t ? `${t.missingLines} líneas` : undefined}
          tone={t?.missingLines ? "hold" : undefined}
        />
        <Kpi
          label="Sobrantes"
          value={t ? q(t.surplusPieces) : "—"}
          sub={t ? `${t.surplusLines} líneas` : undefined}
        />
        <Kpi label="Duplicados" value={t ? q(t.duplicates) : "—"} sub="líneas con doble captura" />
        <Kpi
          label="Errores de localización"
          value={t ? q(t.wrongLocation) : "—"}
          sub="contadas fuera de su lugar"
        />
      </div>
      <Section title="Evolución de la precisión por campaña">
        <TimeChart
          categories={d.campaigns.map((c) => ({ key: c.id, label: c.name }))}
          series={[
            {
              id: "a",
              label: "Precisión",
              slot: 1,
              values: d.campaigns.map((c) => c.accuracy ?? 0),
            },
          ]}
          mode="columns"
          unit="%"
          maxValue={100}
          valueFormat="percent"
          ariaLabel="Precisión de inventario por campaña cerrada"
        />
        <ChartTable>
          <StatTable
            rows={d.campaigns}
            rowKey={(r) => r.id}
            empty="Sin campañas cerradas en el periodo (amplía el rango para ver la evolución)."
            columns={[
              {
                header: "Campaña",
                cell: (r) => (
                  <Link
                    className="text-wait hover:underline"
                    href={`/admin/inventario-fisico/${r.id}`}
                  >
                    {r.name}
                  </Link>
                ),
              },
              { header: "Precisión", cell: (r) => pctText(r.accuracy), align: "right" },
              { header: "Líneas", cell: (r) => q(r.lines), align: "right" },
              { header: "Diferencia", cell: (r) => q(r.netDiffPieces), align: "right" },
              { header: "Valor", cell: (r) => money(r.netDiffValue), align: "right" },
            ]}
          />
        </ChartTable>
      </Section>
      <Section title="Precisión por localización (peor primero)">
        <StatTable
          rows={d.byLocation}
          rowKey={(r) => r.code}
          empty="Sin campañas cerradas en el periodo."
          columns={[
            { header: "Localización", cell: (r) => `${r.code} ${r.name}` },
            { header: "Precisión", cell: (r) => pctText(r.accuracy), align: "right" },
            { header: "Líneas", cell: (r) => q(r.lines), align: "right" },
            { header: "Faltantes", cell: (r) => q(r.missingLines), align: "right" },
            { header: "Sobrantes", cell: (r) => q(r.surplusLines), align: "right" },
            { header: "Duplicados", cell: (r) => q(r.duplicates), align: "right" },
            { header: "Error de loc.", cell: (r) => q(r.wrongLocation), align: "right" },
            { header: "Diferencia", cell: (r) => q(r.netDiffPieces), align: "right" },
          ]}
        />
      </Section>
    </>
  );
}

// ───────────────────────── Usuarios ─────────────────────────

export function UsersTab({ d }: { d: UserStats }) {
  const c = d.compliance;
  return (
    <>
      <div className={grid}>
        <Kpi
          label="Cumplimiento de validaciones"
          value={pctText(c.pct)}
          sub={`${q(c.done)} de ${q(c.required)} requeridas`}
        />
        <Kpi
          label="Validaciones pendientes"
          value={q(c.pending)}
          tone={c.pending ? "hold" : undefined}
        />
        <Kpi label="Usuarios con actividad" value={q(d.users.length)} />
      </div>
      <div className={two}>
        <Section title="Acciones pendientes por rol (ahora)">
          <StatTable
            rows={d.pending}
            rowKey={(r) => r.kind}
            empty="Sin acciones pendientes."
            columns={[
              { header: "Acción", cell: (r) => r.label },
              {
                header: "Rol",
                cell: (r) => r.roles.map((x) => ROLE_LABELS[x]).join(" / ") || "Sin rol definido",
              },
              { header: "Cargas", cell: (r) => q(r.loads), align: "right" },
            ]}
          />
        </Section>
        <Section title="Validaciones realizadas por rol">
          <StatTable
            rows={d.byRole}
            rowKey={(r) => r.role}
            columns={[
              {
                header: "Rol al momento",
                cell: (r) =>
                  `${ROLE_LABELS[r.role]}${r.legacy ? ` (${q(r.legacy)} previas: rol actual)` : ""}`,
              },
              { header: "Sellos CC", cell: (r) => q(r.cycleSeals), align: "right" },
              { header: "Sellos Calidad", cell: (r) => q(r.qualitySeals), align: "right" },
              { header: "Decisiones RCV", cell: (r) => q(r.rcv), align: "right" },
              { header: "Usuarios", cell: (r) => q(r.users), align: "right" },
            ]}
          />
        </Section>
      </div>
      <Section title="Cumplimiento de validaciones por proceso">
        <StatTable
          rows={c.byProcess}
          rowKey={(r) => r.code}
          columns={[
            { header: "Proceso", cell: (r) => `${r.code} ${r.name}` },
            { header: "Requeridas", cell: (r) => q(r.required), align: "right" },
            { header: "Realizadas", cell: (r) => q(r.done), align: "right" },
            { header: "Cumplimiento", cell: (r) => pctText(r.pct), align: "right" },
          ]}
        />
      </Section>
      <Section title="Actividad por usuario" count={d.users.length}>
        <StatTable
          rows={d.users}
          rowKey={(r) => r.username}
          columns={[
            { header: "Usuario", cell: (r) => `${r.name} (${r.username})` },
            { header: "Rol", cell: (r) => ROLE_LABELS[r.role] },
            { header: "Cargas creadas", cell: (r) => q(r.created), align: "right" },
            { header: "Sellos CC", cell: (r) => q(r.cycleSeals), align: "right" },
            { header: "Sellos Calidad", cell: (r) => q(r.qualitySeals), align: "right" },
            { header: "Movimientos", cell: (r) => q(r.moves), align: "right" },
            { header: "RCV", cell: (r) => q(r.rcv), align: "right" },
            { header: "Entradas almacén", cell: (r) => q(r.warehouse), align: "right" },
            { header: "HOLD", cell: (r) => q(r.holds), align: "right" },
            { header: "Cantidad", cell: (r) => q(r.quantity), align: "right" },
            { header: "Scrap", cell: (r) => q(r.scrap), align: "right" },
            { header: "Conteos inv.", cell: (r) => q(r.inventoryCounts), align: "right" },
            { header: "Eventos", cell: (r) => <b>{q(r.total)}</b>, align: "right" },
          ]}
        />
      </Section>
    </>
  );
}
