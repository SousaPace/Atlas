import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getDockBoard } from "@/application/dock";
import { boardAccess } from "@/app/lib/kiosk";
import { SHIPPING_DOCKS } from "@/domain/shipping";
import { prisma } from "@/infrastructure/db/prisma";
import { AtlasBrandLockup } from "@/ui/brand";
import { formatQty, formatTime } from "@/ui/format";
import { cx } from "@/ui/kit";
import { AutoRefresh } from "../../auto-refresh";
import { BoardDenied } from "../../denied";

export const metadata: Metadata = { title: "Andén" };
export const dynamic = "force-dynamic";

/** Rows per column of the checklist; two columns fit on the screen. */
const ROWS_PER_COLUMN = 9;

const PHASE = {
  UPCOMING: { label: "Por iniciar", cls: "bg-wait-bg text-wait" },
  OPEN: { label: "En ventana", cls: "bg-warn-bg text-warn" },
  LATE: { label: "Fuera de ventana", cls: "bg-hold text-white" },
} as const;

/**
 * Dock TV (BR-52): one per dock, one screen, no scroll. Which dock, which customer, the attention
 * window, and the checklist of loads planned for that truck, ticked off as they are scanned onto
 * it. Refreshes every 5 s.
 */
export default async function DockBoardPage({
  params,
  searchParams,
}: PageProps<"/tablero/anden/[n]">) {
  const { n } = await params;
  const dock = Number(n);
  if (!Number.isInteger(dock) || dock < 1 || dock > SHIPPING_DOCKS) notFound();
  const { k } = await searchParams;
  if (!(await boardAccess(k, "warehouse.boxes.view"))) return <BoardDenied />;
  const b = await getDockBoard(prisma, dock, new Date());
  const s = b.current;
  const done = s ? s.items.filter((i) => i.loadedAt).length : 0;
  const total = s?.items.length ?? 0;
  const complete = !!s && total > 0 && done === total;
  const capacity = ROWS_PER_COLUMN * 2;
  const shown = s ? s.items.slice(0, capacity) : [];
  const hiddenPending = s ? s.items.slice(capacity).filter((i) => !i.loadedAt).length : 0;
  // Few boxes: bigger rows so the list uses the whole screen.
  const big = shown.length <= 6;
  const columns = [shown.slice(0, ROWS_PER_COLUMN), shown.slice(ROWS_PER_COLUMN)].filter(
    (c) => c.length,
  );

  return (
    <main className="flex h-dvh flex-col gap-[1.6vh] overflow-hidden bg-surface p-[2vh] text-ink">
      <header className="flex shrink-0 items-stretch gap-6">
        <div className="flex flex-col items-center justify-center rounded-card bg-brand px-8 py-[1vh] text-brand-ink">
          <span className="text-[2.4vh] font-semibold tracking-widest uppercase">Andén</span>
          <span className="text-[11vh] leading-none font-bold tabular">{dock}</span>
        </div>
        <div className="flex min-w-0 flex-1 flex-col justify-center gap-[0.6vh]">
          <span className="text-[2.2vh] font-semibold text-ink-3 uppercase">Cliente</span>
          <span className="truncate text-[6vh] leading-tight font-bold">
            {s ? (s.customer ?? "Sin cliente capturado") : "Sin embarque programado"}
          </span>
          {s && (
            <span className="flex flex-wrap items-center gap-4 text-[2.6vh]">
              <span className="font-mono font-semibold">{s.number}</span>
              <span className="tabular">
                Ventana de atención{" "}
                <b className="text-[3.4vh]">
                  {!s.isToday && `${dayLabel(s.date)} · `}
                  {formatTime(s.windowStart)}–{formatTime(s.windowEnd)}
                </b>
              </span>
              {s.originalWindow && (
                <span className="rounded-badge bg-warn-bg px-3 py-[0.3vh] font-semibold text-warn">
                  Reprogramado · era {formatTime(s.originalWindow.start)}–
                  {formatTime(s.originalWindow.end)}
                </span>
              )}
              {!complete && (
                <span
                  className={cx(
                    "rounded-badge px-3 py-[0.3vh] font-semibold",
                    done > 0 ? "bg-wait-bg text-wait" : PHASE[s.phase].cls,
                  )}
                >
                  {done > 0 ? "Cargando" : PHASE[s.phase].label}
                </span>
              )}
            </span>
          )}
        </div>
        <div className="flex flex-col items-end justify-between">
          <AtlasBrandLockup width={150} className="w-[150px]" />
          <AutoRefresh seconds={5} generatedAt={b.generatedAt} />
        </div>
      </header>

      {!s ? (
        <section className="flex flex-1 flex-col items-center justify-center gap-4 rounded-card border border-line bg-panel">
          <p className="text-[4vh] font-semibold text-ink-2">
            No hay embarques programados en este andén.
          </p>
          {b.shippedToday > 0 && (
            <p className="text-[2.6vh] text-ink-3">
              Embarques salidos hoy de este andén: {b.shippedToday}
            </p>
          )}
        </section>
      ) : (
        <>
          <section
            className={cx(
              "flex shrink-0 items-center gap-6 rounded-card border px-6 py-[1.2vh]",
              complete ? "border-ok bg-ok-bg" : "border-line bg-panel",
            )}
          >
            <span className="tabular text-[5vh] leading-none font-bold">
              {done} <span className="text-[3vh] font-semibold text-ink-3">de</span> {total}
            </span>
            <span className="text-[2.6vh] text-ink-2">cajas arriba del camión</span>
            <div className="h-[2.4vh] flex-1 overflow-hidden rounded-full bg-surface-2">
              <div
                className={cx("h-full rounded-full", complete ? "bg-ok" : "bg-brand")}
                style={{ width: `${total ? (done / total) * 100 : 0}%` }}
              />
            </div>
            {complete && (
              <span className="text-[3.2vh] font-bold text-ok">
                {s.confirmationPrintedAt
                  ? "✓ Completo y hoja impresa: listo para salir"
                  : "✓ Completo: imprime la hoja de confirmación"}
              </span>
            )}
          </section>

          {s.content.length > 0 && (
            <section className="flex shrink-0 flex-wrap gap-[1vh]">
              {s.content.slice(0, 6).map((g) => (
                <span
                  key={`${g.shopOrder}-${g.partNumber}`}
                  className={cx(
                    "tabular rounded-control border px-4 py-[0.6vh] text-[2.4vh]",
                    g.loaded === g.boxes ? "border-ok bg-ok-bg" : "border-line-strong bg-panel",
                  )}
                >
                  <span className="text-ink-3">SO</span> <b>{g.shopOrder}</b>{" "}
                  <span className="text-ink-3">PN</span> <b>{g.partNumber}</b> ·{" "}
                  <b>
                    {g.loaded}/{g.boxes}
                  </b>{" "}
                  {g.boxes === 1 ? "caja" : "cajas"}
                </span>
              ))}
              {s.content.length > 6 && (
                <span className="px-2 py-[0.6vh] text-[2.4vh] text-ink-3">
                  +{s.content.length - 6} SO/PN más
                </span>
              )}
            </section>
          )}

          <section
            className={cx(
              "grid min-h-0 flex-1 gap-[1.6vh]",
              columns.length > 1 ? "grid-cols-2" : "grid-cols-1",
            )}
          >
            {total === 0 && (
              <p className="col-span-full flex items-center justify-center rounded-card border border-line bg-panel text-[3vh] text-ink-3">
                Este embarque aún no tiene cajas planeadas.
              </p>
            )}
            {columns.map((col, ci) => (
              <ul
                key={ci}
                className="flex min-h-0 flex-col overflow-hidden rounded-card border border-line bg-panel"
              >
                {col.map((i) => {
                  const ok = !!i.loadedAt;
                  return (
                    <li
                      key={i.loadCode}
                      className={cx(
                        "flex items-center gap-4 border-b border-line px-4 last:border-b-0",
                        big ? "py-[2vh]" : "py-[0.9vh]",
                        ok && "bg-ok-bg",
                      )}
                    >
                      <span
                        aria-label={ok ? "arriba" : "pendiente"}
                        className={cx(
                          "flex size-[4.4vh] shrink-0 items-center justify-center rounded-[6px] border-[3px] text-[3.2vh] leading-none font-bold",
                          ok ? "border-ok bg-ok text-white" : "border-line-strong bg-panel",
                        )}
                      >
                        {ok ? "✓" : ""}
                      </span>
                      <span
                        className={cx(
                          "w-[22%] shrink-0 font-mono font-bold",
                          big ? "text-[4vh]" : "text-[2.8vh]",
                        )}
                      >
                        {i.loadCode}
                      </span>
                      <span
                        className={cx(
                          "min-w-0 flex-1 truncate",
                          big ? "text-[3.6vh]" : "text-[2.4vh]",
                        )}
                      >
                        <b>{i.partNumber}</b> <span className="text-ink-3">SO {i.shopOrder}</span>
                      </span>
                      <span
                        className={cx(
                          "tabular shrink-0 text-right",
                          big ? "text-[3.6vh]" : "text-[2.4vh]",
                        )}
                      >
                        {formatQty(i.quantity)} pzs
                        <span className="block text-[1.8vh] text-ink-3">
                          {ok ? `arriba ${formatTime(i.loadedAt!)}` : "pendiente"}
                        </span>
                      </span>
                    </li>
                  );
                })}
              </ul>
            ))}
          </section>
        </>
      )}

      {hiddenPending > 0 && (
        <footer className="shrink-0 text-[2.2vh] font-semibold text-warn">
          +{hiddenPending} cajas pendientes más (no caben en pantalla)
        </footer>
      )}
    </main>
  );
}

/** "mié 16 dic" for a plant date "2026-12-16". */
function dayLabel(date: string): string {
  const [y, m, d] = date.split("-").map(Number);
  return new Intl.DateTimeFormat("es-MX", {
    timeZone: "UTC",
    weekday: "short",
    day: "numeric",
    month: "short",
  }).format(new Date(Date.UTC(y, m - 1, d)));
}
