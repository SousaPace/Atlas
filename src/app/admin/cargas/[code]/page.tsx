import type { Metadata } from "next";
import { getLoadDetail } from "@/application/queries/admin";
import { getLoadView } from "@/application/queries/load-view";
import { requirePermission } from "@/app/lib/session";
import { can, isReadOnlyRole } from "@/domain/permissions";
import { parseScannedCode } from "@/domain/ids";
import { ROLE_LABELS, type Role } from "@/domain/states";
import { prisma } from "@/infrastructure/db/prisma";
import { describeEvent } from "@/ui/event-text";
import { formatDateTime, formatQty } from "@/ui/format";
import { activeReasons } from "@/application/queries/config";
import { Banner, cx } from "@/ui/kit";
import { LoadActions } from "@/ui/load-actions";
import { LoadHistory, type HistoryRow } from "@/ui/load-history";
import { buildRouteModel } from "@/ui/load-route";
import { LoadRouteView } from "@/ui/load-route-view";
import { requirementText } from "@/ui/requirement-text";
import { Section } from "@/ui/section";
import { StatusBadge } from "@/ui/status-badge";
import { LoadIncidents } from "./incidents";

export async function generateMetadata({
  params,
}: PageProps<"/admin/cargas/[code]">): Promise<Metadata> {
  const { code } = await params;
  return { title: parseScannedCode(code) ?? "Carga" };
}

const AXIS_LABELS: Record<string, Record<string, string>> = {
  workflow: {
    IN_PROCESS: "En proceso",
    WAITING: "Esperando movimiento",
    ROUTE_COMPLETED: "Ruta completa",
    CLOSED: "Cerrada",
    DEPLETED: "Vacía (0)",
  },
  quality: { OK: "OK", HOLD: "HOLD", REWORK: "Retrabajo", SCRAP: "Scrap" },
  inventory: {
    PRODUCTION: "Producción",
    PRE_WAREHOUSE: "Por entrar a almacén",
    WAREHOUSE: "Almacén",
    OUT: "Fuera de planta",
  },
  shipment: {
    NOT_SHIPPED: "No embarcada",
    PARTIALLY_SHIPPED: "Embarque parcial",
    SHIPPED: "Embarcada",
  },
};
const AXIS_TITLES = {
  quality: "Condición",
  workflow: "Flujo",
  inventory: "Inventario",
  shipment: "Embarque",
} as const;

/** Tone of each state chip: color only where the state already means something. */
function axisTone(axis: keyof typeof AXIS_TITLES, v: string): string {
  if (axis === "quality")
    return v === "OK"
      ? "border-ok/30 bg-ok-bg text-ok"
      : v === "REWORK"
        ? "border-warn/30 bg-warn-bg text-warn"
        : "border-hold/30 bg-hold-bg text-hold";
  if (axis === "workflow" && (v === "CLOSED" || v === "DEPLETED"))
    return "border-done/25 bg-done-bg text-done";
  if (axis === "inventory" && v === "PRE_WAREHOUSE") return "border-wait/30 bg-wait-bg text-wait";
  return "border-line bg-panel text-ink";
}

export default async function LoadDetailPage({ params }: PageProps<"/admin/cargas/[code]">) {
  const user = await requirePermission("admin.view");
  const { code } = await params;
  const [d, view, products] = await Promise.all([
    getLoadDetail(prisma, decodeURIComponent(code)),
    getLoadView(prisma, decodeURIComponent(code), user),
    prisma.product.findMany({
      where: { active: true },
      select: { partNumber: true },
      orderBy: { partNumber: "asc" },
    }),
  ]);
  if (!d || !view) {
    return (
      <p className="rounded-control border border-hold/30 bg-hold-bg p-3 font-semibold text-hold">
        No existe la carga “{decodeURIComponent(code)}”.
      </p>
    );
  }
  const readOnly = isReadOnlyRole(user.role);
  const model = buildRouteModel(d, new Date());
  const place = view.warehouseBoxes.map((b) => b.place).join(", ") || null;
  const currentLabel =
    view.currentStep?.label ??
    (d.states.inventory === "WAREHOUSE" && place
      ? `Almacén · ${place}`
      : AXIS_LABELS.inventory[d.states.inventory]);
  const history: HistoryRow[] = [...d.timeline].reverse().map((e) => {
    const t = describeEvent(e.type, e.payload);
    return {
      id: e.id,
      at: formatDateTime(e.at),
      type: e.type,
      title: t.title,
      detail: t.detail,
      actor: e.actor,
      role: e.actorRole ? (ROLE_LABELS[e.actorRole as Role] ?? e.actorRole) : "—",
      version: e.version,
    };
  });

  return (
    <>
      {/* Identification: LOAD and pieces first, then PN / SO / process, then provenance. */}
      <section className="flex flex-wrap items-start gap-x-8 gap-y-3 rounded-card border border-line bg-panel px-4 py-3 shadow-card">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <h1 className="font-mono text-3xl font-semibold tracking-tight text-ink">
              {d.displayCode}
            </h1>
            <StatusBadge status={d.status} size="lg" />
          </div>
          <dl className="mt-1.5 flex flex-wrap gap-x-6 gap-y-1 text-sm">
            <div className="flex min-w-0 items-baseline gap-1.5">
              <dt className="text-ink-3">PN</dt>
              <dd className="min-w-0">
                <span className="font-mono font-semibold">{d.partNumber}</span>{" "}
                <span className="text-ink-2">{d.description}</span>
              </dd>
            </div>
            <div className="flex items-baseline gap-1.5">
              <dt className="text-ink-3">Shop Order</dt>
              <dd className="font-mono font-semibold">{d.shopOrder}</dd>
            </div>
            <div className="flex min-w-0 items-baseline gap-1.5">
              <dt className="text-ink-3">Proceso actual</dt>
              <dd className="font-semibold">{currentLabel}</dd>
            </div>
          </dl>
          <p className="mt-1 text-xs text-ink-3">
            Creada {formatDateTime(d.createdAt)} por {d.createdBy} · Ruta v{d.routeVersion}{" "}
            (congelada) · Versión de la carga {d.version}
          </p>
        </div>
        <div className="flex flex-col items-end gap-2">
          <div className="text-right">
            <div className="text-xs font-medium text-ink-3">Cantidad actual</div>
            <div className="tabular text-4xl leading-none font-semibold text-ink">
              {formatQty(d.quantity)}
              <span className="ml-1 text-base font-medium text-ink-3">pzs</span>
            </div>
          </div>
          <ul className="flex flex-wrap justify-end gap-1.5" aria-label="Estados de la carga">
            {(Object.keys(AXIS_TITLES) as (keyof typeof AXIS_TITLES)[]).map((k) => (
              <li
                key={k}
                className={cx(
                  "inline-flex items-baseline gap-1 rounded-badge border px-1.5 py-0.5 text-[11px]",
                  axisTone(k, d.states[k]),
                )}
              >
                <span className="font-medium opacity-75">{AXIS_TITLES[k]}</span>
                <span className="font-semibold">{AXIS_LABELS[k][d.states[k]] ?? d.states[k]}</span>
              </li>
            ))}
          </ul>
        </div>
      </section>

      <div className="grid items-start gap-3 lg:grid-cols-[minmax(0,1fr)_19rem] xl:grid-cols-[minmax(0,77fr)_minmax(18rem,23fr)]">
        <div className="flex min-w-0 flex-col gap-3">
          <Section title="Ruta congelada y sellos" count={d.steps.length + 1}>
            <LoadRouteView
              model={model}
              context={{
                quality: d.states.quality,
                workflow: d.states.workflow,
                holdReasons: d.holds.filter((h) => !h.releasedAt).map((h) => h.reason),
                place,
              }}
            />
          </Section>

          <Section
            title="Historial (inmutable)"
            count={d.timeline.length}
            actions={
              <a
                href={`/api/export/cargas/${encodeURIComponent(d.code)}/historial`}
                className="text-sm font-semibold text-wait underline"
              >
                Descargar Excel
              </a>
            }
          >
            <LoadHistory rows={history} />
          </Section>
        </div>

        <div className="flex min-w-0 flex-col gap-3">
          {!readOnly && (
            <Section title="Acciones de administrador" bodyClassName="flex flex-col gap-3 p-3">
              <Banner tone="info" compact role="status">
                {requirementText(view.requirement)}
              </Banner>
              <LoadActions
                view={view}
                variant="admin"
                ticketHref={can(user.role, "ticket.print") ? `/tickets/${d.code}` : undefined}
                partNumbers={products.map((p) => p.partNumber)}
                reasons={await activeReasons(prisma)}
              />
            </Section>
          )}
          {readOnly && (
            <Banner tone="info" compact role="status">
              {requirementText(view.requirement)}
            </Banner>
          )}
          <LoadIncidents d={d} view={view} />
        </div>
      </div>
    </>
  );
}
