import type { LucideIcon } from "lucide-react";
import {
  ChevronRight,
  GitBranch,
  MapPinX,
  OctagonMinus,
  PackageOpen,
  RotateCcw,
  Scale,
  ShieldCheck,
  TriangleAlert,
  Truck,
  Undo2,
} from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import type { LoadDetail } from "@/application/queries/admin";
import type { LoadView } from "@/application/queries/load-view";
import { formatDateTime, formatQty } from "@/ui/format";
import { cx } from "@/ui/kit";

const LINEAGE_KIND: Record<string, string> = {
  MERGE: "enlace",
  SPLIT: "retrabajo parcial",
  RETURN: "devolución",
  CONVERSION: "conversión a variante M",
};

type Indicator = { tone: "hold" | "warn" | "wait" | "done" | "muted"; text: string };

const IND_CLS: Record<Indicator["tone"], string> = {
  hold: "bg-hold-bg text-hold",
  warn: "bg-warn-bg text-warn",
  wait: "bg-wait-bg text-wait",
  done: "bg-done-bg text-done",
  muted: "text-ink-3",
};

const link = "font-mono font-medium text-wait underline-offset-2 hover:underline";

/**
 * "Incidencias y trazabilidad": one panel, one collapsible section per kind. Empty sections stay
 * closed and quiet; active ones (open HOLD, pending increase, misplaced load, rework in progress)
 * open by default and keep their indicator visible when folded. Same information as before.
 */
export function LoadIncidents({ d, view }: { d: LoadDetail; view: LoadView }) {
  const openHolds = d.holds.filter((h) => !h.releasedAt).length;
  const pendingDisc = d.discrepancies.filter((x) => x.status === "PENDING").length;
  const activeRework = d.reworks.filter(
    (w) => w.status === "IN_PROGRESS" || w.status === "REQUESTED",
  ).length;
  const scrapPieces = d.scraps.reduce((a, x) => a + x.quantity, 0);
  const links = d.lineage.parents.length + d.lineage.children.length;

  return (
    <section
      aria-labelledby="incidents-title"
      className="min-w-0 rounded-card border border-line bg-panel shadow-card"
    >
      <header className="flex items-center gap-2 border-b border-line px-3 py-2">
        <h2 id="incidents-title" className="text-[15px] leading-5 font-semibold text-ink">
          Incidencias y trazabilidad
        </h2>
      </header>
      <div className="divide-y divide-line">
        {view.misplacement && (
          <Item
            icon={MapPinX}
            title="Fuera de lugar"
            count={1}
            indicator={{ tone: "hold", text: "Aviso abierto" }}
            active
          >
            <p>
              Debía estar en <b>{view.misplacement.expected}</b>; reportada en{" "}
              <b>{view.misplacement.reported}</b>.
            </p>
            <Meta>
              Reportó {view.misplacement.by} · {formatDateTime(view.misplacement.at)}
            </Meta>
          </Item>
        )}

        <Item
          icon={OctagonMinus}
          title="HOLDs"
          count={d.holds.length}
          indicator={
            openHolds
              ? { tone: "hold", text: `${openHolds} abierto${openHolds === 1 ? "" : "s"}` }
              : d.holds.length
                ? { tone: "done", text: "Liberados" }
                : { tone: "muted", text: "Nunca" }
          }
          active={openHolds > 0}
        >
          {d.holds.length === 0 && <Empty>Nunca ha estado en HOLD.</Empty>}
          <List>
            {d.holds.map((h) => (
              <li key={h.id} className="py-1.5">
                <div className="font-semibold">
                  {h.releasedAt ? (
                    "Liberado · "
                  ) : (
                    <span className="text-hold">
                      <OctagonMinus size={14} aria-hidden className="mr-1 inline align-[-0.15em]" />
                      ABIERTO ·{" "}
                    </span>
                  )}
                  {h.reason}
                </div>
                {h.comment && <div>{h.comment}</div>}
                <Meta>
                  Colocó {h.by} · {formatDateTime(h.at)} · {h.location}
                </Meta>
                {h.releasedAt && (
                  <Meta>
                    Liberó {h.releasedBy} · {formatDateTime(h.releasedAt)} · {h.releaseComment}
                  </Meta>
                )}
              </li>
            ))}
          </List>
        </Item>

        <Item
          icon={Scale}
          title="Discrepancias de cantidad"
          count={d.discrepancies.length}
          indicator={
            pendingDisc
              ? { tone: "hold", text: "Aumento pendiente" }
              : d.discrepancies.length
                ? { tone: "done", text: "Resueltas" }
                : { tone: "muted", text: "Sin solicitudes" }
          }
          active={pendingDisc > 0}
        >
          {d.discrepancies.length === 0 && <Empty>Sin solicitudes de aumento.</Empty>}
          <List>
            {d.discrepancies.map((x) => (
              <li key={x.id} className="py-1.5">
                <div className="font-semibold">
                  {x.previousQty} → {x.proposedQty} ·{" "}
                  {{ PENDING: "PENDIENTE", APPROVED: "Aprobado", REJECTED: "Rechazado" }[x.status]}
                </div>
                <div>{x.reason}</div>
                <Meta>
                  Solicitó {x.by} · {formatDateTime(x.at)}
                </Meta>
                {x.resolvedAt && (
                  <Meta>
                    Resolvió {x.resolvedBy} · {formatDateTime(x.resolvedAt)} · {x.note}
                  </Meta>
                )}
              </li>
            ))}
          </List>
        </Item>

        <Item
          icon={RotateCcw}
          title="Retrabajos"
          count={d.reworks.length}
          indicator={
            activeRework
              ? { tone: "warn", text: "En curso" }
              : d.reworks.length
                ? { tone: "done", text: "Cerrados" }
                : { tone: "muted", text: "Sin retrabajos" }
          }
          active={activeRework > 0}
        >
          {d.reworks.length === 0 && <Empty>Sin retrabajos.</Empty>}
          <List>
            {d.reworks.map((w) => (
              <li key={`${w.kind}-${w.id}`} className="py-1.5">
                <div className="font-semibold">
                  {w.kind === "FULL" && "Retrabajo de toda la carga"}
                  {w.kind === "CHILD" && (
                    <>
                      Carga hija de{" "}
                      <Link className={link} href={`/admin/cargas/${w.otherCode}`}>
                        {w.otherCode}
                      </Link>
                    </>
                  )}
                  {w.kind === "SPLIT_OUT" && (
                    <>
                      Separó{" "}
                      <Link className={link} href={`/admin/cargas/${w.otherCode}`}>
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
                <Meta>
                  Autorizó {w.by}
                  {w.administrative && " (excepción administrativa)"} · {formatDateTime(w.at)}
                  {w.completedAt && ` · terminó ${formatDateTime(w.completedAt)}`}
                </Meta>
              </li>
            ))}
          </List>
        </Item>

        <Item
          icon={TriangleAlert}
          title="Scrap"
          count={d.scraps.length}
          indicator={
            d.scraps.length
              ? { tone: "hold", text: `${formatQty(scrapPieces)} pzs` }
              : { tone: "muted", text: "Sin scrap" }
          }
        >
          {d.scraps.length === 0 && <Empty>Sin scrap registrado.</Empty>}
          <List>
            {d.scraps.map((x, i) => (
              <li key={i} className="py-1.5">
                <b>{formatQty(x.quantity)} pzs</b> · {x.reason}
                {x.fromHold && (
                  <span className="ml-1 text-xs font-semibold text-hold">(resolución de HOLD)</span>
                )}
                <Meta>
                  {x.by} · {formatDateTime(x.at)} · {x.location}
                </Meta>
              </li>
            ))}
          </List>
        </Item>

        <Item
          icon={GitBranch}
          title="Genealogía (enlaces)"
          count={links}
          indicator={
            links
              ? { tone: "wait", text: `${links} enlace${links === 1 ? "" : "s"}` }
              : { tone: "muted", text: "Original" }
          }
        >
          {links === 0 ? (
            <Empty>Carga original: sin enlaces.</Empty>
          ) : (
            <ul className="flex flex-col gap-1">
              {d.lineage.parents.map((l, i) => (
                <li key={`p${i}`}>
                  ← recibió {formatQty(l.quantity)} pzs de{" "}
                  <Link href={`/admin/cargas/${l.code}`} className={link}>
                    {l.code}
                  </Link>{" "}
                  ({LINEAGE_KIND[l.kind]})
                </li>
              ))}
              {d.lineage.children.map((l, i) => (
                <li key={`c${i}`}>
                  → aportó {formatQty(l.quantity)} pzs a{" "}
                  <Link href={`/admin/cargas/${l.code}`} className={link}>
                    {l.code}
                  </Link>{" "}
                  ({LINEAGE_KIND[l.kind]})
                </li>
              ))}
            </ul>
          )}
        </Item>

        {d.shipments.length > 0 && (
          <Item
            icon={Truck}
            title="Embarques"
            count={d.shipments.length}
            indicator={{
              tone: "done",
              text: d.shipments.some((s) => s.status === "SHIPPED") ? "Embarcada" : "En borrador",
            }}
          >
            <List>
              {d.shipments.map((sh) => (
                <li key={sh.shipmentId} className="py-1.5">
                  <Link href={`/embarques/${sh.shipmentId}`} className={link}>
                    {sh.number}
                  </Link>{" "}
                  · {formatQty(sh.quantity)} pzs ·{" "}
                  {{ DRAFT: "Borrador", SHIPPED: "Embarcado", CANCELLED: "Cancelado" }[sh.status]}
                  {sh.returned > 0 && ` · devueltas ${formatQty(sh.returned)}`}
                  {sh.shippedAt && <Meta>Salió {formatDateTime(sh.shippedAt)}</Meta>}
                </li>
              ))}
            </List>
          </Item>
        )}

        {d.returnInfo && (
          <Item
            icon={Undo2}
            title="Devolución de cliente"
            count={1}
            indicator={
              d.returnInfo.resolution === "PENDING"
                ? { tone: "warn", text: "Disposición pendiente" }
                : { tone: "done", text: "Resuelta" }
            }
            active={d.returnInfo.resolution === "PENDING"}
          >
            <div>
              Original{" "}
              <Link href={`/admin/cargas/${d.returnInfo.originalCode}`} className={link}>
                {d.returnInfo.originalCode}
              </Link>{" "}
              · embarque {d.returnInfo.shipmentNumber}
            </div>
            <div>
              Motivo: <b>{d.returnInfo.reason}</b> {d.returnInfo.notes && `· ${d.returnInfo.notes}`}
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
          </Item>
        )}

        {/* BR-44: RCV is no longer digital; old reviews stay visible as history only. */}
        {d.rcv.length > 0 && (
          <Item
            icon={ShieldCheck}
            title="RCV (histórico)"
            count={d.rcv.length}
            indicator={{ tone: "done", text: "Histórico" }}
          >
            <List>
              {d.rcv.map((r, i) => (
                <li key={i} className="py-1.5">
                  <b className={r.decision === "REJECTED" ? "text-hold" : "text-ok"}>
                    {r.decision === "APPROVED" ? "✓ Aprobado" : "✕ Rechazado"}
                  </b>{" "}
                  {r.reason ?? r.comment ?? ""}
                  <Meta>
                    {r.by} · {formatDateTime(r.at)}
                  </Meta>
                </li>
              ))}
            </List>
          </Item>
        )}

        {view.warehouseBoxes.length > 0 && (
          <Item
            icon={PackageOpen}
            title="Ubicación en almacén"
            count={view.warehouseBoxes.reduce((a, b) => a + b.boxes, 0)}
            indicator={{ tone: "done", text: view.warehouseBoxes.map((b) => b.place).join(", ") }}
          >
            <List>
              {view.warehouseBoxes.map((b) => (
                <li key={b.place} className="py-1">
                  <b className="font-mono">{b.place}</b> · {b.boxes} caja{b.boxes === 1 ? "" : "s"}
                  {b.pieces > 0 && ` · ${formatQty(b.pieces)} pzs`}
                </li>
              ))}
            </List>
          </Item>
        )}
      </div>
    </section>
  );
}

function Item({
  icon: Icon,
  title,
  count,
  indicator,
  active = false,
  children,
}: {
  icon: LucideIcon;
  title: string;
  count: number;
  indicator: Indicator;
  active?: boolean;
  children: ReactNode;
}) {
  const empty = count === 0;
  return (
    <details open={active} className="group">
      <summary
        className={cx(
          "flex cursor-pointer list-none items-center gap-2 px-3 py-2 text-sm select-none hover:bg-hover [&::-webkit-details-marker]:hidden",
          active && "border-l-[3px]",
          active &&
            (indicator.tone === "warn" ? "border-l-edge-warning" : "border-l-edge-critical"),
        )}
      >
        <ChevronRight
          size={14}
          aria-hidden
          className="shrink-0 text-ink-3 transition-transform group-open:rotate-90 motion-reduce:transition-none"
        />
        <Icon
          size={15}
          aria-hidden
          className={cx("shrink-0", empty ? "text-ink-3" : "text-ink-2")}
        />
        <span
          className={cx(
            "min-w-0 flex-1 leading-tight font-semibold",
            empty ? "text-ink-3" : "text-ink",
          )}
        >
          {title}
        </span>
        <span className="tabular rounded-badge bg-surface-2 px-1.5 text-xs font-semibold text-ink-2">
          {count}
        </span>
        <span
          className={cx(
            "max-w-[40%] shrink-0 truncate rounded-badge px-1.5 py-0.5 text-[11px] font-semibold",
            IND_CLS[indicator.tone],
          )}
          title={indicator.text}
        >
          {indicator.text}
        </span>
      </summary>
      <div className="px-3 pb-2.5 pl-9 text-[13px] text-ink">{children}</div>
    </details>
  );
}

function List({ children }: { children: ReactNode }) {
  return <ul className="divide-y divide-line">{children}</ul>;
}

function Meta({ children }: { children: ReactNode }) {
  return <div className="text-xs text-ink-3">{children}</div>;
}

function Empty({ children }: { children: ReactNode }) {
  return <p className="text-xs text-ink-3">{children}</p>;
}
