import type { Metadata } from "next";
import Link from "next/link";
import { currentInventory, inventoryEvolution } from "@/application/queries/stats/inventory";
import { getLossStats } from "@/application/queries/stats/losses";
import { getPhysicalStats } from "@/application/queries/stats/physical";
import { getProcessStats } from "@/application/queries/stats/processes";
import { getProductionStats } from "@/application/queries/stats/production";
import { getQualityStats } from "@/application/queries/stats/quality";
import { resolveStatsScope, type StatsScope } from "@/application/queries/stats/scope";
import { getShipmentStats } from "@/application/queries/stats/shipments";
import { getStatsSummary } from "@/application/queries/stats/summary";
import { getUserStats } from "@/application/queries/stats/users";
import { requirePermission } from "@/app/lib/session";
import { plantDateOf, plantTimeZone, shiftNames, type ScheduleSource } from "@/domain/shifts";
import {
  PRESET_LABELS,
  STATS_TABS,
  TAB_LABELS,
  filtersToQuery,
  parseStatsFilters,
} from "@/domain/stats/filters";
import { getShiftHistory } from "@/infrastructure/config/shift-schedule";
import { prisma } from "@/infrastructure/db/prisma";
import { Section } from "@/ui/section";
import { NotApplicable, Notes } from "@/ui/stats";
import { ExportPicker } from "./export-picker";
import { FilterBar, type FilterOptions } from "./filter-bar";
import { FILTERS_BY_TAB, FILTER_LABELS, SUMMARY_NOTES, TAB_NOTES, type FilterKey } from "./notes";
import {
  InventoryTab,
  LossesTab,
  PhysicalTab,
  ProcessesTab,
  ProductionTab,
  QualityTab,
  ShipmentsTab,
  SummaryTiles,
  UsersTab,
} from "./sections";

export const metadata: Metadata = { title: "Estadísticas" };

async function filterOptions(schedule: ScheduleSource): Promise<FilterOptions> {
  const [products, processes, locations, users] = await Promise.all([
    prisma.product.findMany({
      orderBy: { partNumber: "asc" },
      select: { partNumber: true, description: true },
    }),
    prisma.process.findMany({ orderBy: { code: "asc" }, select: { code: true, name: true } }),
    prisma.inventoryLocation.findMany({
      orderBy: { code: "asc" },
      select: { code: true, name: true },
    }),
    prisma.user.findMany({
      orderBy: { displayName: "asc" },
      select: { username: true, displayName: true },
    }),
  ]);
  return {
    products: products.map((p) => ({ pn: p.partNumber, description: p.description ?? "" })),
    processes: processes.map((p) => ({ code: p.code, name: p.name ?? "" })),
    shifts: shiftNames(schedule),
    locations,
    users: users.map((u) => ({ username: u.username, name: u.displayName })),
  };
}

async function TabContent({ scope, schedule }: { scope: StatsScope; schedule: ScheduleSource }) {
  switch (scope.filters.tab) {
    case "produccion":
      return (
        <ProductionTab
          d={await getProductionStats(prisma, scope, schedule)}
          buckets={scope.buckets}
        />
      );
    case "inventario": {
      const [cur, evo] = await Promise.all([
        currentInventory(prisma, scope),
        inventoryEvolution(prisma, scope),
      ]);
      return <InventoryTab cur={cur} evo={evo} />;
    }
    case "perdidas":
      return <LossesTab d={await getLossStats(prisma, scope)} buckets={scope.buckets} />;
    case "procesos":
      return <ProcessesTab d={await getProcessStats(prisma, scope)} />;
    case "calidad":
      return <QualityTab d={await getQualityStats(prisma, scope)} />;
    case "embarques":
      return <ShipmentsTab d={await getShipmentStats(prisma, scope)} buckets={scope.buckets} />;
    case "inventario-fisico":
      return <PhysicalTab d={await getPhysicalStats(prisma, scope)} />;
    case "usuarios":
      return <UsersTab d={await getUserStats(prisma, scope)} />;
  }
}

const dateText = (s: string) =>
  new Intl.DateTimeFormat("es-MX", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(`${s}T00:00:00Z`));

export default async function StatsPage({ searchParams }: PageProps<"/admin/estadisticas">) {
  await requirePermission("stats.view");
  const schedule = await getShiftHistory(prisma);
  const now = new Date();
  const filters = parseStatsFilters(await searchParams, plantDateOf(now, plantTimeZone(schedule)));
  const scope = await resolveStatsScope(prisma, filters, schedule, now);
  const [summary, options] = await Promise.all([
    getStatsSummary(prisma, scope, schedule),
    filterOptions(schedule),
  ]);

  const applicable = FILTERS_BY_TAB[filters.tab];
  const active: [FilterKey, string | null][] = [
    ["pn", filters.pn],
    ["proc", filters.process],
    ["turno", filters.shift],
    ["loc", filters.location],
    ["usr", filters.user],
  ];
  const notApplicable = active
    .filter(([k, v]) => v && !applicable.includes(k))
    .map(([k, v]) => `${FILTER_LABELS[k]} ${v}`);

  return (
    <>
      <div className="flex flex-wrap items-baseline gap-x-3">
        <h1 className="text-2xl font-semibold">Estadísticas</h1>
        <div className="ml-auto self-center sm:order-last">
          <ExportPicker filters={filters} />
        </div>
        <p className="text-sm text-ink-2">
          {PRESET_LABELS[filters.preset]}: {dateText(filters.fromDate)} – {dateText(filters.toDate)}
          {filters.shift ? ` · ${filters.shift}` : ""}
          {filters.pn ? ` · ${filters.pn}` : ""}
          {filters.process ? ` · proceso ${filters.process}` : ""}
          {filters.location ? ` · ${filters.location}` : ""}
          {filters.user ? ` · ${filters.user}` : ""}
        </p>
      </div>

      <FilterBar filters={filters} options={options} applicable={applicable} />

      {[
        ...filters.notices,
        ...scope.unknown.map(
          (u) => `${u} no existe: las métricas que usan ese filtro quedan vacías.`,
        ),
      ].map((n) => (
        <p
          key={n}
          role="status"
          className="rounded-control border border-warn/30 bg-warn-bg px-2 py-1 text-sm font-semibold text-warn"
        >
          {n}
        </p>
      ))}

      <Section title="Resumen ejecutivo">
        <div className="flex flex-col gap-2 p-1">
          <SummaryTiles s={summary} />
          <Notes notes={SUMMARY_NOTES} />
        </div>
      </Section>

      <nav
        aria-label="Secciones de estadísticas"
        className="flex flex-wrap gap-x-5 border-b border-line"
      >
        {STATS_TABS.map((t) => (
          <Link
            key={t}
            href={`/admin/estadisticas?${filtersToQuery(filters, { tab: t })}`}
            aria-current={t === filters.tab ? "page" : undefined}
            className={`-mb-px border-b-2 px-1 py-2 text-sm transition-colors duration-150 ${
              t === filters.tab
                ? "border-accent font-semibold text-brand"
                : "border-transparent font-medium text-ink-3 hover:text-brand"
            }`}
          >
            {TAB_LABELS[t]}
          </Link>
        ))}
      </nav>

      <NotApplicable items={notApplicable} />
      <TabContent scope={scope} schedule={schedule} />
      <Notes notes={TAB_NOTES[filters.tab]} />
    </>
  );
}
