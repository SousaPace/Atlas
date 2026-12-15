import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { listWarehouseBoxes, type BoxView } from "@/application/warehouse";
import { requirePermission } from "@/app/lib/session";
import { can } from "@/domain/permissions";
import { DEFAULT_SHIFT_SCHEDULE, plantDateOf } from "@/domain/shifts";
import { UNKNOWN_PART } from "@/domain/warehouse/box";
import { warehouseLocations } from "@/domain/warehouse/places";
import { prisma } from "@/infrastructure/db/prisma";
import { AppHeader } from "@/ui/app-header";
import { formatQty } from "@/ui/format";
import {
  Badge,
  EmptyState,
  KpiCard,
  PageHeader,
  Panel,
  btnPrimary,
  btnSecondary,
  cx,
  inputClass,
  labelClass,
  table,
} from "@/ui/kit";
import { BoxForm } from "./box-form";
import { warehouseEnabled } from "./enabled";

export const metadata: Metadata = { title: "Almacén FG / WIP" };

const PAGE = 100;

type Filters = { lugar: string; tipo: string; pn: string; estado: string; page: number };

function filterBoxes(boxes: BoxView[], f: Filters) {
  const pn = f.pn.trim().toUpperCase();
  return boxes.filter(
    (b) =>
      (!f.lugar || `${b.rack}|${b.side}` === f.lugar) &&
      (!f.tipo || b.kind === f.tipo) &&
      (!pn || (b.partNumber ?? "").toUpperCase().includes(pn)) &&
      (f.estado !== "incompletas" || b.missingFields.length > 0) &&
      (f.estado !== "completas" || b.missingFields.length === 0) &&
      (f.estado !== "fuera" || b.misplaced !== null),
  );
}

/** FG / WIP warehouse: Atlas is the source of truth since 2026-12-11 (docs/WAREHOUSE.md). */
export default async function WarehousePage({ searchParams }: PageProps<"/almacen">) {
  if (!warehouseEnabled()) notFound();
  const user = await requirePermission("warehouse.boxes.view");
  const canManage = can(user.role, "warehouse.boxes.manage");
  const sp = await searchParams;
  const str = (k: string) => (typeof sp[k] === "string" ? (sp[k] as string) : "");
  const f: Filters = {
    lugar: str("lugar"),
    tipo: str("tipo"),
    pn: str("pn"),
    estado: str("estado"),
    page: Math.max(1, Number(str("page")) || 1),
  };

  const boxes = await listWarehouseBoxes(prisma);
  const locations = warehouseLocations();
  const shown = filterBoxes(boxes, f);
  const pages = Math.max(1, Math.ceil(shown.length / PAGE));
  const page = Math.min(f.page, pages);
  const rows = shown.slice((page - 1) * PAGE, page * PAGE);
  const today = plantDateOf(new Date(), DEFAULT_SHIFT_SCHEDULE.timeZone);

  const wip = boxes.filter((b) => b.kind === "WIP");
  const fg = boxes.filter((b) => b.kind === "FG");
  const pieces = (l: BoxView[]) => l.reduce((s, b) => s + (b.pieces ?? 0), 0);
  const incomplete = boxes.filter((b) => b.missingFields.length > 0).length;
  const outOfZone = boxes.filter((b) => b.misplaced).length;

  const perPlace = locations.map((l) => {
    const here = boxes.filter((b) => b.rack === l.rack && b.side === l.side);
    return {
      ...l,
      total: here.length,
      fg: here.filter((b) => b.kind === "FG").length,
      wip: here.filter((b) => b.kind === "WIP").length,
      incomplete: here.filter((b) => b.missingFields.length > 0).length,
      misplaced: here.filter((b) => b.misplaced).length,
      parts: new Set(here.map((b) => b.partNumber ?? UNKNOWN_PART)).size,
    };
  });

  const qs = (patch: Partial<Filters>) => {
    const p = new URLSearchParams();
    const all = { ...f, page, ...patch };
    for (const [k, v] of Object.entries(all)) if (v && !(k === "page" && v === 1)) p.set(k, String(v));
    const s = p.toString();
    return s ? `/almacen?${s}` : "/almacen";
  };

  return (
    <>
      <AppHeader user={user} />
      <main className="flex w-full flex-1 flex-col gap-3 p-3 sm:px-4 xl:px-5">
        <PageHeader
          title="Almacén FG / WIP"
          subtitle="Cajas por rack, lado y posición. ATLAS es la fuente; ARGOS lo consulta."
          right={
            <a href="/api/export/almacen" className={btnSecondary}>
              Descargar Excel
            </a>
          }
        />

        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-6">
          <KpiCard label="Cajas" value={formatQty(boxes.length)} />
          <KpiCard label="WIP" value={formatQty(wip.length)} detail={`${formatQty(pieces(wip))} piezas`} />
          <KpiCard label="FG" value={formatQty(fg.length)} detail={`${formatQty(pieces(fg))} piezas`} />
          <KpiCard label="Piezas registradas" value={formatQty(pieces(boxes))} detail="Solo cajas con piezas capturadas" />
          <KpiCard
            label="Incompletas"
            value={formatQty(incomplete)}
            tone={incomplete ? "gap" : "default"}
            detail="Les falta parte, paso WIP, posición, piezas o fecha"
          />
          <KpiCard
            label="Fuera de zona"
            value={formatQty(outOfZone)}
            tone={outOfZone ? "warning" : "default"}
            detail="Solo aviso: el tipo no corresponde a la zona"
          />
        </div>

        {canManage && (
          <details className="group rounded-card border border-line bg-panel shadow-card" open={boxes.length === 0}>
            <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-3 py-2.5">
              <span className="text-[15px] font-semibold text-ink">Capturar cajas</span>
              <span className={cx(btnPrimary, "group-open:hidden")}>+ Capturar</span>
            </summary>
            <div className="border-t border-line px-3 py-3">
              <BoxForm mode="create" today={today} />
            </div>
          </details>
        )}

        <Panel
          title="Ocupación por lado"
          subtitle="Racks: 30 posiciones × 6 cajas = 180 por lado. Áreas AD: capacidad sin definir."
          bodyClassName="px-0 pb-1"
        >
          <div className={table.wrap}>
            <table className={table.table}>
              <thead className={table.thead}>
                <tr>
                  <th className={table.th}>Lugar</th>
                  <th className={table.th}>Zona</th>
                  <th className={table.thNum}>Cajas</th>
                  <th className={table.thNum}>Capacidad</th>
                  <th className={table.thNum}>Ocupación</th>
                  <th className={table.thNum}>WIP</th>
                  <th className={table.thNum}>FG</th>
                  <th className={table.thNum}>Partes</th>
                  <th className={table.thNum}>Incompletas</th>
                  <th className={table.thNum}>Fuera de zona</th>
                </tr>
              </thead>
              <tbody>
                {perPlace.map((l) => (
                  <tr key={`${l.rack}|${l.side}`} className={table.tr}>
                    <td className={table.td}>
                      <Link href={qs({ lugar: `${l.rack}|${l.side}`, page: 1 })} className={table.link}>
                        {l.type === "RACK" ? `${l.rack} · ${l.side}` : l.rack}
                      </Link>
                    </td>
                    <td className={cx(table.td, "text-xs")}>
                      {l.zoneLabel ?? <Badge tone="warning">Sin sub-área (pendiente de planta)</Badge>}
                    </td>
                    <td className={table.tdNum}>{l.total}</td>
                    <td className={table.tdNum}>{l.capacity ?? <span className="text-ink-3">sin definir</span>}</td>
                    <td className={table.tdNum}>
                      {l.capacity ? `${Math.round((l.total / l.capacity) * 100)}%` : "—"}
                    </td>
                    <td className={table.tdNum}>{l.wip}</td>
                    <td className={table.tdNum}>{l.fg}</td>
                    <td className={table.tdNum}>{l.parts || ""}</td>
                    <td className={table.tdNum}>{l.incomplete || ""}</td>
                    <td className={cx(table.tdNum, l.misplaced ? "font-semibold text-warn" : "")}>
                      {l.misplaced || ""}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>

        <Panel
          title={`Cajas (${formatQty(shown.length)}${shown.length !== boxes.length ? ` de ${formatQty(boxes.length)}` : ""})`}
          bodyClassName="px-0 pb-1"
        >
          <form method="get" className="flex flex-wrap items-end gap-2 px-3 pb-2">
            <label className={labelClass}>
              Lugar
              <select name="lugar" defaultValue={f.lugar} className={cx(inputClass, "w-40")}>
                <option value="">Todos</option>
                {locations.map((l) => (
                  <option key={`${l.rack}|${l.side}`} value={`${l.rack}|${l.side}`}>
                    {l.type === "RACK" ? `${l.rack} · ${l.side}` : l.rack}
                  </option>
                ))}
              </select>
            </label>
            <label className={labelClass}>
              Tipo
              <select name="tipo" defaultValue={f.tipo} className={cx(inputClass, "w-24")}>
                <option value="">Todos</option>
                <option value="WIP">WIP</option>
                <option value="FG">FG</option>
              </select>
            </label>
            <label className={labelClass}>
              Número de parte
              <input name="pn" defaultValue={f.pn} className={cx(inputClass, "w-40 font-mono")} />
            </label>
            <label className={labelClass}>
              Estado
              <select name="estado" defaultValue={f.estado} className={cx(inputClass, "w-40")}>
                <option value="">Todas</option>
                <option value="incompletas">Incompletas</option>
                <option value="completas">Completas</option>
                <option value="fuera">Fuera de zona</option>
              </select>
            </label>
            <button className={btnSecondary}>Filtrar</button>
            {(f.lugar || f.tipo || f.pn || f.estado) && (
              <Link href="/almacen" className={btnSecondary}>
                Quitar filtros
              </Link>
            )}
          </form>
          <div className={table.wrap}>
            <table className={table.table}>
              <thead className={table.thead}>
                <tr>
                  <th className={table.th}>Lugar</th>
                  <th className={table.th}>Tipo</th>
                  <th className={table.th}>Número de parte</th>
                  <th className={table.th}>Paso WIP</th>
                  <th className={table.thNum}>Piezas</th>
                  <th className={table.th}>Fecha añadida</th>
                  <th className={table.th}>Shop order</th>
                  <th className={table.th}>Carga</th>
                  <th className={table.th}>Avisos</th>
                  <th className={table.th}></th>
                </tr>
              </thead>
              <tbody>
                {rows.length === 0 && (
                  <tr>
                    <td colSpan={10}>
                      <EmptyState className="px-3">Sin cajas con estos filtros.</EmptyState>
                    </td>
                  </tr>
                )}
                {rows.map((b) => (
                  <tr key={b.id} className={table.tr}>
                    <td className={cx(table.td, "whitespace-nowrap")}>
                      {b.rack === b.side ? b.rack : `${b.side}${b.position ?? "?"}`}
                      {b.rack !== b.side && <span className="ml-1 text-xs text-ink-3">({b.rack})</span>}
                    </td>
                    <td className={table.td}>
                      <Badge tone={b.kind === "FG" ? "success" : "info"}>{b.kind}</Badge>
                    </td>
                    <td className={cx(table.td, table.mono)}>{b.partNumber ?? <span className="text-ink-3">—</span>}</td>
                    <td className={cx(table.td, table.mono)}>
                      {b.wipStepCode ? `${b.wipStepSeq ?? "?"} · ${b.wipStepCode}` : ""}
                    </td>
                    <td className={table.tdNum}>{b.pieces === null ? "—" : formatQty(b.pieces)}</td>
                    <td className={table.td}>{b.addedOn ?? "—"}</td>
                    <td className={cx(table.td, table.mono)}>{b.shopOrder ?? ""}</td>
                    <td className={table.td}>
                      {b.loadCode ? (
                        <Link href={`/piso/carga/${b.loadCode}`} className={table.link}>
                          {b.loadCode}
                        </Link>
                      ) : (
                        <span className="text-xs text-ink-3">sin carga</span>
                      )}
                    </td>
                    <td className={table.td}>
                      <span className="flex flex-wrap gap-1">
                        {b.missingFields.length > 0 && (
                          <Badge tone="warning" title={`Falta: ${b.missingFields.join(", ")}`}>
                            Incompleta ({b.missingFields.length})
                          </Badge>
                        )}
                        {b.misplaced && <Badge tone="critical">{b.misplaced}</Badge>}
                      </span>
                    </td>
                    <td className={table.td}>
                      <Link href={`/almacen/${b.id}`} className="text-xs font-semibold text-wait hover:underline">
                        {canManage ? "Editar / historial" : "Historial"}
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {pages > 1 && (
            <div className="flex items-center justify-end gap-2 px-3 pt-2 text-xs text-ink-3">
              {page > 1 && (
                <Link href={qs({ page: page - 1 })} className={cx(btnSecondary, "h-7")}>
                  ← Anterior
                </Link>
              )}
              <span className="tabular">
                Página {page} de {pages}
              </span>
              {page < pages && (
                <Link href={qs({ page: page + 1 })} className={cx(btnSecondary, "h-7")}>
                  Siguiente →
                </Link>
              )}
            </div>
          )}
        </Panel>
      </main>
    </>
  );
}
