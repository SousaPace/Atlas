import type { Metadata } from "next";
import { OctagonMinus, Printer } from "lucide-react";
import Link from "next/link";
import { getLoadDetail } from "@/application/queries/admin";
import { getLoadView } from "@/application/queries/load-view";
import { requirePermission } from "@/app/lib/session";
import { can, isReadOnlyRole } from "@/domain/permissions";
import { parseScannedCode } from "@/domain/ids";
import { ROLE_LABELS, type Role } from "@/domain/states";
import { prisma } from "@/infrastructure/db/prisma";
import { describeEvent } from "@/ui/event-text";
import { formatDateTime, formatMinutes, formatQty, minutesBetween } from "@/ui/format";
import { activeReasons } from "@/application/queries/config";
import { LoadActions } from "@/ui/load-actions";
import { requirementText } from "@/ui/requirement-text";
import { Section } from "@/ui/section";
import { StatusBadge } from "@/ui/status-badge";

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
  workflow: "Flujo",
  quality: "Calidad",
  inventory: "Inventario",
  shipment: "Embarque",
};
const LINEAGE_KIND: Record<string, string> = {
  MERGE: "enlace",
  SPLIT: "retrabajo parcial",
  RETURN: "devolución",
  CONVERSION: "conversión a variante M",
};
const STEP_STATUS: Record<string, string> = {
  PENDING: "○ Pendiente",
  IN_PROCESS: "▶ Actual",
  COMPLETED: "✓ Completado",
  SKIPPED: "– Omitido",
};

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
  const th = "px-2 py-1 text-left text-xs text-ink-3";
  const td = "px-2 py-1 align-top";

  return (
    <>
      {/* Header */}
      <section className="flex flex-wrap items-start gap-x-8 gap-y-2 rounded-card border border-line bg-panel p-3 shadow-card">
        <div>
          <div className="flex items-center gap-3">
            <h1 className="font-mono text-3xl font-semibold">{d.displayCode}</h1>
            <StatusBadge status={d.status} size="lg" />
          </div>
          <p className="text-sm text-ink-2">
            Creada {formatDateTime(d.createdAt)} por {d.createdBy} · ruta v{d.routeVersion}{" "}
            (congelada) · versión {d.version}
          </p>
        </div>
        <dl className="grid grid-cols-[auto_auto] gap-x-3 text-sm">
          <dt className="text-ink-2">PN</dt>
          <dd className="font-semibold">
            {d.partNumber} <span className="font-normal text-ink-2">{d.description}</span>
          </dd>
          <dt className="text-ink-2">Shop Order</dt>
          <dd className="font-semibold">{d.shopOrder}</dd>
          <dt className="text-ink-2">Proceso</dt>
          <dd className="font-semibold">
            {view.currentStep?.label ?? AXIS_LABELS.inventory[d.states.inventory]}
          </dd>
        </dl>
        <div>
          <div className="text-xs font-medium text-ink-3">Cantidad actual</div>
          <div className="text-4xl font-semibold">{formatQty(d.quantity)}</div>
        </div>
        <dl className="grid grid-cols-2 gap-x-4 gap-y-0.5 text-sm">
          {(Object.keys(AXIS_TITLES) as (keyof typeof AXIS_TITLES)[]).map((k) => (
            <div key={k} className="contents">
              <dt className="text-ink-2">{AXIS_TITLES[k]}</dt>
              <dd className="font-semibold">{AXIS_LABELS[k][d.states[k]] ?? d.states[k]}</dd>
            </div>
          ))}
        </dl>
      </section>

      <div className="grid gap-3 xl:grid-cols-[1fr_24rem]">
        <div className="flex flex-col gap-3">
          <Section title="Ruta congelada y sellos" count={d.steps.length + 1}>
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-line">
                  <th className={th}>#</th>
                  <th className={th}>Proceso</th>
                  <th className={th}>Estado</th>
                  <th className={th}>Llegada</th>
                  <th className={th}>Tiempo / objetivo</th>
                  <th className={th}>Cycle Counter</th>
                  <th className={th}>Calidad</th>
                </tr>
              </thead>
              <tbody>
                {d.steps.flatMap((s, i) => {
                  // BR-54: "Entrada a almacén" goes right before SHIP (or last, without SHIP).
                  const entryHere =
                    s.isShip && !d.steps.slice(0, i).some((x) => x.isShip) ? (
                      <WarehouseEntryRow key="entrada" stage={d.stages.warehouseEntry} />
                    ) : null;
                  const mins = minutesBetween(s.arrivedAt, s.completedAt);
                  const over = mins !== null && s.targetMinutes !== null && mins > s.targetMinutes;
                  const cycle = s.seals.find((x) => x.type === "CYCLE");
                  const quality = s.seals.find((x) => x.type === "QUALITY");
                  if (s.isShip) {
                    const scan = s.status === "COMPLETED" ? d.stages.shipScan : null;
                    return [
                      entryHere,
                      <tr key={s.position} className="border-b border-line">
                        <td className={td}>{s.position}</td>
                        <td className={`${td} font-semibold`}>
                          {s.label}
                          <div className="text-xs font-normal text-ink-2">
                            Se cumple al escanear la caja en el andén
                          </div>
                        </td>
                        <td className={td}>
                          {s.status === "COMPLETED" ? "✓ Subida al camión" : STEP_STATUS[s.status]}
                        </td>
                        <td className={`${td} whitespace-nowrap`}>
                          {scan ? formatDateTime(scan.at) : "—"}
                        </td>
                        <td className={td}>—</td>
                        <td className={td}>
                          {scan ? (
                            <>
                              ✓ {scan.by} · {scan.shipmentNumber}
                              {scan.dock ? ` · andén ${scan.dock}` : ""}
                            </>
                          ) : (
                            <span className="text-ink-3">Escaneo en el andén</span>
                          )}
                        </td>
                        <td className={td}>
                          <span className="text-ink-3">No aplica</span>
                        </td>
                      </tr>,
                    ];
                  }
                  return [
                    entryHere,
                    <tr
                      key={s.position}
                      className={`border-b border-line ${s.isCurrent ? "bg-wait-bg" : ""}`}
                    >
                      <td className={td}>{s.position}</td>
                      <td className={`${td} font-semibold`}>
                        {s.label}
                        {s.kind === "REWORK" && (
                          <span className="ml-1 text-xs text-warn">RETRABAJO</span>
                        )}
                      </td>
                      <td className={td}>{STEP_STATUS[s.status]}</td>
                      <td className={`${td} whitespace-nowrap`}>
                        {s.arrivedAt ? formatDateTime(s.arrivedAt) : "—"}
                      </td>
                      <td className={`${td} ${over ? "font-semibold text-hold" : ""}`}>
                        {mins !== null ? formatMinutes(mins) : "—"}
                        {s.targetMinutes ? ` / ${formatMinutes(s.targetMinutes)}` : ""}
                        {over && " ▲"}
                      </td>
                      <td className={td}>
                        {cycle ? (
                          <>
                            ✓ {cycle.by} · {formatQty(cycle.quantity)} pzs
                            <div className="text-xs text-ink-2">{formatDateTime(cycle.at)}</div>
                          </>
                        ) : s.status === "PENDING" || s.status === "SKIPPED" ? (
                          "—"
                        ) : (
                          <span className="font-semibold text-hold">Pendiente</span>
                        )}
                      </td>
                      <td className={td}>
                        {!s.requiresQualitySeal ? (
                          <span className="text-ink-3">No aplica</span>
                        ) : quality ? (
                          <>
                            ✓ {quality.by}
                            <div className="text-xs text-ink-2">{formatDateTime(quality.at)}</div>
                          </>
                        ) : s.status === "PENDING" ? (
                          "—"
                        ) : (
                          <span className="font-semibold text-hold">Pendiente</span>
                        )}
                      </td>
                    </tr>,
                  ];
                })}
                {!d.steps.some((x) => x.isShip) && (
                  <WarehouseEntryRow stage={d.stages.warehouseEntry} />
                )}
              </tbody>
            </table>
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
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-line">
                  <th className={th}>Fecha</th>
                  <th className={th}>Evento</th>
                  <th className={th}>Detalle</th>
                  <th className={th}>Usuario</th>
                  <th className={th}>v</th>
                </tr>
              </thead>
              <tbody>
                {[...d.timeline].reverse().map((e) => {
                  const t = describeEvent(e.type, e.payload);
                  return (
                    <tr key={e.id} className="border-b border-line">
                      <td className={`${td} whitespace-nowrap text-ink-2`}>
                        {formatDateTime(e.at)}
                      </td>
                      <td className={`${td} font-semibold whitespace-nowrap`}>{t.title}</td>
                      <td className={td}>{t.detail}</td>
                      <td className={`${td} whitespace-nowrap`}>
                        {e.actor}
                        {e.actorRole && (
                          <div className="text-xs text-ink-2">
                            {ROLE_LABELS[e.actorRole as Role]}
                          </div>
                        )}
                      </td>
                      <td className={`${td} text-ink-3`}>{e.version}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </Section>
        </div>

        <div className="flex flex-col gap-3">
          {!isReadOnlyRole(user.role) && (
            <Section title="Acciones de administrador">
              <div className="p-1">
                <p className="mb-2 rounded-control border-l-[3px] border-l-edge-info bg-wait-bg p-2 text-sm font-semibold text-wait">
                  {requirementText(view.requirement)}
                </p>
                {can(user.role, "ticket.print") && (
                  <Link
                    href={`/tickets/${d.code}`}
                    className="mb-2 flex h-14 items-center gap-2 rounded-control border border-line-strong bg-panel px-3 text-lg font-semibold text-ink hover:bg-surface-2"
                  >
                    <Printer size={20} aria-hidden />
                    REIMPRIMIR TICKET
                  </Link>
                )}
                <LoadActions
                  view={view}
                  partNumbers={products.map((p) => p.partNumber)}
                  reasons={await activeReasons(prisma)}
                />
              </div>
            </Section>
          )}

          <Section
            title="HOLDs"
            count={d.holds.length}
            tone={d.holds.some((h) => !h.releasedAt) ? "hold" : "neutral"}
          >
            {d.holds.length === 0 && (
              <p className="p-2 text-sm text-ink-3">Nunca ha estado en HOLD.</p>
            )}
            <ul className="divide-y divide-line text-sm">
              {d.holds.map((h) => (
                <li key={h.id} className="p-2">
                  <div className="font-semibold">
                    {h.releasedAt ? (
                      "Liberado · "
                    ) : (
                      <span className="text-hold">
                        <OctagonMinus
                          size={15}
                          aria-hidden
                          className="mr-1 inline align-[-0.15em]"
                        />
                        ABIERTO ·{" "}
                      </span>
                    )}
                    {h.reason}
                  </div>
                  {h.comment && <div>{h.comment}</div>}
                  <div className="text-xs text-ink-2">
                    Colocó {h.by} · {formatDateTime(h.at)} · {h.location}
                  </div>
                  {h.releasedAt && (
                    <div className="text-xs text-ink-2">
                      Liberó {h.releasedBy} · {formatDateTime(h.releasedAt)} · {h.releaseComment}
                    </div>
                  )}
                </li>
              ))}
            </ul>
          </Section>

          <Section title="Discrepancias de cantidad" count={d.discrepancies.length}>
            {d.discrepancies.length === 0 && (
              <p className="p-2 text-sm text-ink-3">Sin solicitudes de aumento.</p>
            )}
            <ul className="divide-y divide-line text-sm">
              {d.discrepancies.map((x) => (
                <li key={x.id} className="p-2">
                  <div className="font-semibold">
                    {x.previousQty} → {x.proposedQty} ·{" "}
                    {
                      { PENDING: "PENDIENTE", APPROVED: "Aprobado", REJECTED: "Rechazado" }[
                        x.status
                      ]
                    }
                  </div>
                  <div>{x.reason}</div>
                  <div className="text-xs text-ink-2">
                    Solicitó {x.by} · {formatDateTime(x.at)}
                  </div>
                  {x.resolvedAt && (
                    <div className="text-xs text-ink-2">
                      Resolvió {x.resolvedBy} · {formatDateTime(x.resolvedAt)} · {x.note}
                    </div>
                  )}
                </li>
              ))}
            </ul>
          </Section>

          {/* BR-44: RCV is no longer digital; old reviews stay visible as history only. */}
          {d.rcv.length > 0 && (
            <Section title="RCV (histórico)" count={d.rcv.length}>
              <ul className="divide-y divide-line text-sm">
                {d.rcv.map((r, i) => (
                  <li key={i} className="p-2">
                    <b className={r.decision === "REJECTED" ? "text-hold" : "text-ok"}>
                      {r.decision === "APPROVED" ? "✓ Aprobado" : "✕ Rechazado"}
                    </b>{" "}
                    {r.reason ?? r.comment ?? ""}
                    <div className="text-xs text-ink-2">
                      {r.by} · {formatDateTime(r.at)}
                    </div>
                  </li>
                ))}
              </ul>
            </Section>
          )}

          {d.returnInfo && (
            <Section title="Devolución de cliente" tone="warn">
              <div className="p-2 text-sm">
                <div>
                  Original{" "}
                  <Link
                    href={`/admin/cargas/${d.returnInfo.originalCode}`}
                    className="font-mono font-semibold text-wait underline"
                  >
                    {d.returnInfo.originalCode}
                  </Link>{" "}
                  · embarque {d.returnInfo.shipmentNumber}
                </div>
                <div>
                  Motivo: <b>{d.returnInfo.reason}</b>{" "}
                  {d.returnInfo.notes && `· ${d.returnInfo.notes}`}
                </div>
                <div>
                  Disposición:{" "}
                  <b>
                    {
                      {
                        PENDING: "PENDIENTE",
                        RESTOCK: "Regresa a inventario (vía entrada a almacén)",
                        SCRAP: "Scrap",
                        REWORK: "Retrabajo",
                      }[d.returnInfo.resolution]
                    }
                  </b>
                  {d.returnInfo.resolutionNote && ` · ${d.returnInfo.resolutionNote}`}
                </div>
              </div>
            </Section>
          )}

          <Section
            title="Retrabajos"
            count={d.reworks.length}
            tone={d.reworks.some((w) => w.status === "IN_PROGRESS") ? "warn" : "neutral"}
          >
            {d.reworks.length === 0 && <p className="p-2 text-sm text-ink-3">Sin retrabajos.</p>}
            <ul className="divide-y divide-line text-sm">
              {d.reworks.map((w) => (
                <li key={`${w.kind}-${w.id}`} className="p-2">
                  <div className="font-semibold">
                    {w.kind === "FULL" && "Retrabajo de toda la carga"}
                    {w.kind === "CHILD" && (
                      <>
                        Carga hija de{" "}
                        <Link
                          className="font-mono text-wait underline"
                          href={`/admin/cargas/${w.otherCode}`}
                        >
                          {w.otherCode}
                        </Link>
                      </>
                    )}
                    {w.kind === "SPLIT_OUT" && (
                      <>
                        Separó{" "}
                        <Link
                          className="font-mono text-wait underline"
                          href={`/admin/cargas/${w.otherCode}`}
                        >
                          {w.otherCode}
                        </Link>
                      </>
                    )}{" "}
                    · {formatQty(w.quantity)} pzs ·{" "}
                    {
                      {
                        REQUESTED: "Solicitado",
                        IN_PROGRESS: "En curso",
                        COMPLETED: "Completado",
                        CANCELLED: "Cancelado",
                      }[w.status]
                    }
                  </div>
                  <div>{w.reason}</div>
                  <div className="text-xs text-ink-2">
                    Autorizó {w.by}
                    {w.administrative && " (excepción administrativa)"} · {formatDateTime(w.at)}
                    {w.completedAt && ` · terminó ${formatDateTime(w.completedAt)}`}
                  </div>
                </li>
              ))}
            </ul>
          </Section>

          <Section title="Scrap" count={d.scraps.length}>
            {d.scraps.length === 0 && (
              <p className="p-2 text-sm text-ink-3">Sin scrap registrado.</p>
            )}
            <ul className="divide-y divide-line text-sm">
              {d.scraps.map((x, i) => (
                <li key={i} className="p-2">
                  <b>{formatQty(x.quantity)} pzs</b> · {x.reason}
                  {x.fromHold && (
                    <span className="ml-1 text-xs font-semibold text-hold">
                      (resolución de HOLD)
                    </span>
                  )}
                  <div className="text-xs text-ink-2">
                    {x.by} · {formatDateTime(x.at)} · {x.location}
                  </div>
                </li>
              ))}
            </ul>
          </Section>

          {d.shipments.length > 0 && (
            <Section title="Embarques" count={d.shipments.length}>
              <ul className="divide-y divide-line text-sm">
                {d.shipments.map((sh) => (
                  <li key={sh.shipmentId} className="p-2">
                    <Link
                      href={`/embarques/${sh.shipmentId}`}
                      className="font-mono font-semibold text-wait underline"
                    >
                      {sh.number}
                    </Link>{" "}
                    · {formatQty(sh.quantity)} pzs ·{" "}
                    {{ DRAFT: "Borrador", SHIPPED: "Embarcado", CANCELLED: "Cancelado" }[sh.status]}
                    {sh.returned > 0 && ` · devueltas ${formatQty(sh.returned)}`}
                    {sh.shippedAt && (
                      <div className="text-xs text-ink-2">Salió {formatDateTime(sh.shippedAt)}</div>
                    )}
                  </li>
                ))}
              </ul>
            </Section>
          )}

          <Section title="Genealogía (enlaces)">
            {d.lineage.parents.length === 0 && d.lineage.children.length === 0 ? (
              <p className="p-2 text-sm text-ink-3">Carga original: sin enlaces.</p>
            ) : (
              <ul className="p-2 text-sm">
                {d.lineage.parents.map((l, i) => (
                  <li key={`p${i}`}>
                    ← recibió {formatQty(l.quantity)} pzs de{" "}
                    <Link
                      href={`/admin/cargas/${l.code}`}
                      className="font-mono text-wait underline"
                    >
                      {l.code}
                    </Link>{" "}
                    ({LINEAGE_KIND[l.kind]})
                  </li>
                ))}
                {d.lineage.children.map((l, i) => (
                  <li key={`c${i}`}>
                    → aportó {formatQty(l.quantity)} pzs a{" "}
                    <Link
                      href={`/admin/cargas/${l.code}`}
                      className="font-mono text-wait underline"
                    >
                      {l.code}
                    </Link>{" "}
                    ({LINEAGE_KIND[l.kind]})
                  </li>
                ))}
              </ul>
            )}
          </Section>
        </div>
      </div>
    </>
  );
}

/** BR-54: the warehouse entry step (Warehouse confirms the load arrived), in the route table. */
function WarehouseEntryRow({
  stage,
}: {
  stage: NonNullable<Awaited<ReturnType<typeof getLoadDetail>>>["stages"]["warehouseEntry"];
}) {
  const td = "px-2 py-1 align-top";
  const mins = minutesBetween(stage.arrivedAt, stage.at);
  return (
    <tr className={`border-b border-line ${stage.status === "IN_PROCESS" ? "bg-wait-bg" : ""}`}>
      <td className={td}>—</td>
      <td className={`${td} font-semibold`}>
        Entrada a almacén
        <div className="text-xs font-normal text-ink-2">Almacén confirma que llegó (FG)</div>
      </td>
      <td className={td}>{STEP_STATUS[stage.status]}</td>
      <td className={`${td} whitespace-nowrap`}>
        {stage.arrivedAt ? formatDateTime(stage.arrivedAt) : "—"}
      </td>
      <td className={td}>{mins !== null ? formatMinutes(mins) : "—"}</td>
      <td className={td}>
        {stage.by && stage.at ? (
          <>
            ✓ {stage.by} (Almacén)
            <div className="text-xs text-ink-2">{formatDateTime(stage.at)}</div>
          </>
        ) : stage.status === "IN_PROCESS" ? (
          <span className="font-semibold text-hold">Pendiente</span>
        ) : (
          "—"
        )}
      </td>
      <td className={td}>
        <span className="text-ink-3">No aplica</span>
      </td>
    </tr>
  );
}
