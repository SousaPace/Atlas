import type { Metadata } from "next";
import { Fragment } from "react";
import { getWarehouseBoard, type ReadinessGroup } from "@/application/queries/warehouse-board";
import { boardAccess } from "@/app/lib/kiosk";
import { prisma } from "@/infrastructure/db/prisma";
import { AtlasBrandLockup } from "@/ui/brand";
import { formatQty, formatTime } from "@/ui/format";
import { cx } from "@/ui/kit";
import { AutoRefresh } from "../auto-refresh";
import { BoardDenied } from "../denied";

export const metadata: Metadata = { title: "Tablero de almacén" };
export const dynamic = "force-dynamic";

/** Shipments of today that fit on the screen (each with its SO/PN lines); the rest: "+N más". */
const MAX_SHIPMENT_ROWS = 4;
/** SO/PN lines shown under each shipment. */
const MAX_CONTENT_LINES = 3;

const PHASE = {
  UPCOMING: { label: "Programado", cls: "bg-wait-bg text-wait" },
  OPEN: { label: "En ventana", cls: "bg-warn-bg text-warn" },
  LATE: { label: "Tarde", cls: "bg-hold text-white" },
} as const;

/**
 * Warehouse TV board (BR-50, BR-51): one screen, no scroll, no clicks. What is about to arrive,
 * today's shipments by attention window, and WIP boxes ready for finishing / machining.
 * Refreshes every 30 s.
 */
export default async function WarehouseBoardPage({ searchParams }: PageProps<"/tablero/almacen">) {
  const { k } = await searchParams;
  if (!(await boardAccess(k, "warehouse.boxes.view"))) return <BoardDenied />;
  const b = await getWarehouseBoard(prisma, new Date());
  // Pending ones first (by window), the ones already shipped today after them.
  const ordered = [
    ...b.shipments.filter((s) => s.status !== "SHIPPED"),
    ...b.shipments.filter((s) => s.status === "SHIPPED"),
  ];
  const shown = ordered.slice(0, MAX_SHIPMENT_ROWS);
  const hidden = b.shipments.length - shown.length;
  const day = new Intl.DateTimeFormat("es-MX", {
    timeZone: b.timeZone,
    weekday: "long",
    day: "numeric",
    month: "long",
  }).format(new Date(b.generatedAt));

  return (
    <main className="flex h-dvh flex-col gap-[1.6vh] overflow-hidden bg-surface p-[2vh] text-ink">
      <header className="flex shrink-0 items-center gap-6 border-b-2 border-accent pb-[1.2vh]">
        <AtlasBrandLockup width={176} className="w-[176px]" />
        <h1 className="text-4xl font-semibold">Almacén</h1>
        <span className="text-2xl text-ink-2 first-letter:uppercase">{day}</span>
        <span className="ml-auto">
          <AutoRefresh seconds={30} generatedAt={b.generatedAt} />
        </span>
      </header>

      <section className="grid min-h-0 shrink-0 grid-cols-3 gap-[1.6vh]">
        <Tile title="Por llegar al almacén">
          <Row
            label="En camino (ruta terminada)"
            value={b.incoming.onTheWay.loads}
            unit="cargas"
            pieces={b.incoming.onTheWay.pieces}
          />
          <Row
            label="En su último paso"
            value={b.incoming.atLastStep.loads}
            unit="cargas"
            pieces={b.incoming.atLastStep.pieces}
          />
        </Tile>
        <WipTile title="WIP listo para acabado" g={b.wip.ACABADO} />
        <WipTile title="WIP listo para maquinado" g={b.wip.MAQUINADO} />
      </section>

      <section className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-card border border-line bg-panel shadow-card">
        <h2 className="shrink-0 border-b border-line px-5 py-[1vh] text-2xl font-semibold">
          Embarques de hoy
          <span className="ml-3 text-xl font-normal text-ink-3">{b.shipments.length}</span>
          {hidden > 0 && (
            <span className="ml-4 text-xl font-semibold text-ink-2">
              · se muestran {shown.length}, +{hidden} más
            </span>
          )}
        </h2>
        {shown.length === 0 ? (
          <p className="flex flex-1 items-center justify-center text-2xl text-ink-3">
            No hay embarques programados para hoy.
          </p>
        ) : (
          <table className="w-full table-fixed text-[2.6vh]">
            <thead>
              <tr className="text-left text-[1.8vh] font-semibold text-ink-3 uppercase">
                <th className="w-[16%] px-5 py-[0.8vh]">Ventana</th>
                <th className="w-[8%] px-3">Andén</th>
                <th className="w-[25%] px-3">Cliente</th>
                <th className="w-[13%] px-3">Embarque</th>
                <th className="w-[10%] px-3 text-right">Cajas</th>
                <th className="w-[10%] px-3 text-right">Piezas</th>
                <th className="w-[15%] px-5 text-right">Estado</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((s) => {
                const done = s.status === "SHIPPED";
                const phase = PHASE[s.phase];
                const status = done
                  ? { label: "Embarcado", cls: "bg-done-bg text-done" }
                  : s.printed && s.loaded === s.boxes
                    ? { label: "Listo para salir", cls: "bg-ok-bg text-ok" }
                    : s.loaded > 0
                      ? { label: `Cargando ${s.loaded}/${s.boxes}`, cls: "bg-wait-bg text-wait" }
                      : phase;
                const lines = s.content.slice(0, MAX_CONTENT_LINES);
                const more = s.content.length - lines.length;
                return (
                  <Fragment key={s.id}>
                    <tr className={cx("border-t border-line", done && "text-ink-3")}>
                      <td className="tabular px-5 pt-[0.8vh] font-semibold">
                        {formatTime(s.windowStart)}–{formatTime(s.windowEnd)}
                        {s.originalWindow && (
                          <span className="block text-[1.6vh] font-semibold whitespace-nowrap text-warn">
                            Reprogramado · era {formatTime(s.originalWindow.start)}
                          </span>
                        )}
                      </td>
                      <td className="tabular px-3 pt-[0.8vh] text-[3.2vh] font-bold">{s.dock}</td>
                      <td className="truncate px-3 pt-[0.8vh] font-semibold">
                        {s.customer ?? "—"}
                      </td>
                      <td className="truncate px-3 pt-[0.8vh] font-mono">{s.number}</td>
                      <td className="tabular px-3 pt-[0.8vh] text-right">{s.boxes}</td>
                      <td className="tabular px-3 pt-[0.8vh] text-right">{formatQty(s.pieces)}</td>
                      <td className="px-5 pt-[0.8vh] text-right">
                        <span
                          className={cx(
                            "inline-block rounded-badge px-3 py-[0.3vh] text-[2vh] font-semibold whitespace-nowrap",
                            status.cls,
                          )}
                        >
                          {status.label}
                        </span>
                      </td>
                    </tr>
                    <tr className={cx(done && "text-ink-3")}>
                      <td />
                      <td colSpan={6} className="px-3 pb-[0.8vh]">
                        <ul className="flex flex-wrap gap-x-6 gap-y-[0.2vh] text-[2vh]">
                          {lines.map((g) => (
                            <li key={`${g.shopOrder}-${g.partNumber}`} className="tabular">
                              <span className="text-ink-3">SO</span> <b>{g.shopOrder}</b>{" "}
                              <span className="text-ink-3">PN</span> <b>{g.partNumber}</b> ·{" "}
                              {g.boxes} {g.boxes === 1 ? "caja" : "cajas"}
                            </li>
                          ))}
                          {more > 0 && <li className="text-ink-3">+{more} SO/PN más</li>}
                          {lines.length === 0 && (
                            <li className="text-ink-3">Sin cajas planeadas</li>
                          )}
                        </ul>
                      </td>
                    </tr>
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        )}
      </section>

      <footer className="flex shrink-0 flex-wrap gap-x-8 text-[1.8vh] text-ink-3">
        <span>
          Otro WIP: {formatQty(b.wip.OTRO.boxes)} cajas (su siguiente paso no es acabado ni
          maquinado)
        </span>
        {b.wip.SIN_DATO.boxes > 0 && (
          <span className="font-semibold text-warn">
            Sin dato: {formatQty(b.wip.SIN_DATO.boxes)} cajas WIP sin ruta o sin paso registrado
          </span>
        )}
        {b.unscheduledDrafts > 0 && (
          <span className="font-semibold text-warn">
            {b.unscheduledDrafts} embarque{b.unscheduledDrafts === 1 ? "" : "s"} en borrador sin
            andén ni ventana
          </span>
        )}
      </footer>
    </main>
  );
}

function Tile({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-[1vh] rounded-card border border-line bg-panel px-5 py-[1.4vh] shadow-card">
      <h2 className="text-2xl font-semibold text-ink-2">{title}</h2>
      {children}
    </div>
  );
}

function Row({
  label,
  value,
  unit,
  pieces,
}: {
  label: string;
  value: number;
  unit: string;
  pieces: number;
}) {
  return (
    <div className="flex items-baseline justify-between gap-3 border-t border-line pt-[0.8vh]">
      <span className="text-[2.2vh] text-ink-2">{label}</span>
      <span className="tabular text-right">
        <span className="text-[5vh] leading-none font-bold">{formatQty(value)}</span>
        <span className="ml-2 text-[2vh] text-ink-3">{unit}</span>
        <span className="block text-[2vh] text-ink-3">{formatQty(pieces)} pzs</span>
      </span>
    </div>
  );
}

function WipTile({ title, g }: { title: string; g: ReadinessGroup }) {
  return (
    <Tile title={title}>
      <div className="tabular flex items-baseline gap-3">
        <span className="text-[7vh] leading-none font-bold">{formatQty(g.boxes)}</span>
        <span className="text-[2.4vh] text-ink-3">cajas</span>
        <span className="ml-auto text-[3vh] font-semibold">{formatQty(g.pieces)} pzs</span>
      </div>
      <ul className="flex flex-col text-[2vh]">
        {g.byProcess.slice(0, 3).map((p) => (
          <li key={p.code} className="flex justify-between gap-3 border-t border-line py-[0.4vh]">
            <span className="truncate">
              <span className="font-mono font-semibold">{p.code}</span>{" "}
              <span className="text-ink-3">{p.name ?? ""}</span>
            </span>
            <span className="tabular shrink-0">{formatQty(p.boxes)} cajas</span>
          </li>
        ))}
      </ul>
      {g.boxesWithoutPieces > 0 && (
        <p className="text-[1.8vh] font-semibold text-warn">
          {g.boxesWithoutPieces} cajas sin piezas capturadas (no suman)
        </p>
      )}
    </Tile>
  );
}
