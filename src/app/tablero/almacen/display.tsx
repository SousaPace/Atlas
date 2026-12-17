"use client";

import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import type {
  DisplayBox,
  DisplayShipment,
  DockStatus,
  IncomingLoad,
  WarehouseDisplay as Data,
  WipPanel,
} from "@/application/queries/warehouse-display";
import { useTvUnit } from "@/ui/adaptive-list";
import { AtlasBrandLockup } from "@/ui/brand";
import { chunk, orderIncoming, paginateGroups, rowsThatFit } from "@/ui/tv-pages";

/**
 * Warehouse TV display (BR-56, redesigned 2026-12-17): a 100" screen at the warehouse entrance for
 * the forklift drivers. Read-only, no interaction, one screen, five sections always in the same
 * place. What is left to do comes first (the boxes of every truck still being loaded), what is done
 * is summarized (the day's counters), and the docks are always visible.
 *
 * One type and row scale for the whole screen (TV tokens below, reference px of 1920×1080 scaled
 * by --u): sizes never change with the amount of data. When a list does not fit its section it
 * pages inside that section only. Polls every POLL_MS without reloading; when the server cannot
 * be reached it keeps the last good data and says so.
 */

const POLL_MS = 15_000;
/** Data older than this is shown as out of date. */
const STALE_MS = 45_000;
/** Time on screen of each page of a paginated section (start 12–15 s; tune on the real TV). */
const PAGE_MS = { shipments: 13_000, incoming: 12_000, wip: 12_000 } as const;

/** TV tokens: reference px at 1920×1080. */
const T = { title: 26, head: 16, main: 22, sec: 18, kpi: 48, row: 40, gap: 12 } as const;

/** Reference px → CSS length. */
const u = (n: number) => `calc(var(--u) * ${n})`;
const TOKENS = {
  "--u": "min(calc(100vw / 1920), calc(100vh / 1080))",
  "--tv-title": u(T.title),
  "--tv-head": u(T.head),
  "--tv-main": u(T.main),
  "--tv-sec": u(T.sec),
  "--tv-kpi": u(T.kpi),
  "--tv-row": u(T.row),
  "--tv-gap": u(T.gap),
} as CSSProperties;
type Size = "title" | "head" | "main" | "sec" | "kpi";
const f = (s: Size): CSSProperties => ({ fontSize: `var(--tv-${s})`, lineHeight: 1.15 });
const ROW: CSSProperties = { height: "var(--tv-row)" };

function hm(iso: string | Date, timeZone: string) {
  return new Intl.DateTimeFormat("es-MX", {
    timeZone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(new Date(iso));
}
function dayLabel(iso: string | Date, timeZone: string) {
  return new Intl.DateTimeFormat("es-MX", {
    timeZone,
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
  }).format(new Date(iso));
}
function shortDate(iso: string, timeZone: string) {
  return new Intl.DateTimeFormat("es-MX", { timeZone, day: "numeric", month: "short" }).format(
    new Date(iso),
  );
}
const qty = (n: number) => n.toLocaleString("es-MX");
const plural = (n: number, one: string, many: string) => (n === 1 ? one : many);

type Tone = "ok" | "wait" | "warn" | "hold" | "idle";
const TONE: Record<Tone, { badge: string; edge: string }> = {
  ok: { badge: "bg-ok-bg text-ok", edge: "border-l-ok" },
  wait: { badge: "bg-wait-bg text-wait", edge: "border-l-accent" },
  warn: { badge: "bg-warn-bg text-warn", edge: "border-l-edge-warning" },
  hold: { badge: "bg-hold-bg text-hold", edge: "border-l-hold" },
  idle: { badge: "bg-panel text-ink-3", edge: "border-l-line-strong" },
};

/** Operational state of a dock's shipment, from real scans (BR-52) and its window (BR-53). */
function shipmentState(
  s: DisplayShipment,
  timeZone: string,
  /** The table already shows the window: "Programado" without the time. */
  short = false,
): { label: string; tone: Tone } {
  if (s.loadComplete)
    return { label: s.printed ? "Listo para salir" : "Carga completa", tone: "ok" };
  if (s.loaded > 0) return { label: "Cargando", tone: "wait" };
  if (s.phase === "LATE") return { label: "Fuera de ventana", tone: "hold" };
  if (s.phase === "OPEN") return { label: "En ventana", tone: "warn" };
  return {
    label: short
      ? "Programado"
      : s.isToday
        ? `Programado ${hm(s.windowStart, timeZone)}`
        : `Programado ${shortDate(s.windowStart, timeZone)}`,
    tone: "wait",
  };
}

// ───────────────────────── Layout hooks ─────────────────────────

/** Whole rows (of --tv-row) that fit the measured element; null until measured. */
function useFitRows() {
  const ref = useRef<HTMLDivElement>(null);
  const unit = useTvUnit();
  const [height, setHeight] = useState<number | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setHeight(e.contentRect.height));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return { ref, rows: height === null ? null : rowsThatFit(height, T.row * unit) };
}

/**
 * Page on screen of a section with `pages` pages. It keeps turning when the data refreshes (it is
 * not reset to the first page); with one page it stays there.
 */
function useRotatingPage(pages: number, ms: number) {
  const [tick, setTick] = useState(0);
  const paging = pages > 1;
  useEffect(() => {
    if (!paging) return;
    const t = setInterval(() => setTick((x) => x + 1), ms);
    return () => clearInterval(t);
  }, [paging, ms]);
  return paging ? tick % pages : 0;
}

// ───────────────────────── Screen ─────────────────────────

export function WarehouseDisplay({ initial, k }: { initial: Data; k: string | null }) {
  const [data, setData] = useState(initial);
  const [lastOk, setLastOk] = useState(() => new Date(initial.generatedAt).getTime());
  const [now, setNow] = useState<number | null>(null);

  useEffect(() => {
    const tick = () => setNow(Date.now());
    tick();
    const clock = setInterval(tick, 5_000);
    let alive = true;
    const poll = async () => {
      try {
        const res = await fetch(`/tablero/almacen/datos${k ? `?k=${encodeURIComponent(k)}` : ""}`, {
          cache: "no-store",
        });
        if (!res.ok) throw new Error(String(res.status));
        const next = (await res.json()) as Data;
        if (!alive) return;
        setData(next);
        setLastOk(Date.now());
      } catch {
        // Keep the last good data on screen (never zeros); the header says it is out of date.
      }
    };
    const t = setInterval(poll, POLL_MS);
    return () => {
      alive = false;
      clearInterval(clock);
      clearInterval(t);
    };
  }, [k]);

  const stale = now !== null && now - lastOk > STALE_MS;

  return (
    <main
      className="flex h-dvh flex-col overflow-hidden bg-canvas text-ink"
      style={{ ...TOKENS, padding: u(16), gap: "var(--tv-gap)" }}
    >
      <Header data={data} now={now} lastOk={lastOk} stale={stale} />
      <DockStrip docks={data.docks} shipments={data.shipments} timeZone={data.timeZone} />
      <div
        className="grid min-h-0 flex-1"
        style={{ gridTemplateColumns: "63fr 37fr", gap: "var(--tv-gap)" }}
      >
        <div className="flex min-h-0 min-w-0 flex-col" style={{ gap: "var(--tv-gap)" }}>
          <ActiveShipments data={data} />
          <DaySummaryCard data={data} />
        </div>
        <div
          className="grid min-h-0 min-w-0"
          style={{ gridTemplateRows: "53fr 47fr", gap: "var(--tv-gap)" }}
        >
          <IncomingCard data={data} />
          <div
            className="grid min-h-0"
            style={{ gridTemplateColumns: "1fr 1fr", gap: "var(--tv-gap)" }}
          >
            <WipCard name="acabado" g={data.wip.finishing} />
            <WipCard name="maquinado" g={data.wip.machining} />
          </div>
        </div>
      </div>
    </main>
  );
}

// ───────────────────────── Header ─────────────────────────

function Header({
  data,
  now,
  lastOk,
  stale,
}: {
  data: Data;
  now: number | null;
  lastOk: number;
  stale: boolean;
}) {
  const tz = data.timeZone;
  return (
    <header
      className="flex shrink-0 items-center border-b-2 border-accent"
      style={{ gap: u(24), paddingBottom: u(8) }}
    >
      <span style={{ width: u(170) }}>
        <AtlasBrandLockup width={340} className="w-full" />
      </span>
      <h1 className="font-semibold" style={{ fontSize: u(36), lineHeight: 1.1 }}>
        Almacén
      </h1>
      <span className="text-ink-2 first-letter:uppercase" style={f("title")}>
        {now ? dayLabel(new Date(now), tz) : ""}
      </span>
      <span className="ml-auto flex items-center" style={{ gap: u(20) }}>
        {stale ? (
          <span
            className="rounded-control bg-hold-bg font-semibold text-hold"
            style={{ ...f("sec"), padding: `${u(6)} ${u(14)}` }}
          >
            Sin conexión · datos de las {hm(new Date(lastOk), tz)}, pueden estar desactualizados
          </span>
        ) : null}
        <span className="tabular text-right">
          <span className="block font-semibold" style={{ fontSize: u(44), lineHeight: 1 }}>
            {now ? hm(new Date(now), tz) : "—"}
          </span>
          <span
            className={`flex items-center justify-end ${stale ? "text-hold" : "text-ink-3"}`}
            style={{ ...f("head"), gap: u(6), marginTop: u(2) }}
          >
            <span
              aria-hidden
              className={`inline-block rounded-full ${stale ? "bg-hold" : "bg-ok"}`}
              style={{ width: u(10), height: u(10) }}
            />
            {stale ? "Sin conexión" : "En línea"} · actualizado {hm(new Date(lastOk), tz)}
          </span>
        </span>
      </span>
    </header>
  );
}

// ───────────────────────── Dock strip ─────────────────────────

function DockStrip({
  docks,
  shipments,
  timeZone,
}: {
  docks: DockStatus[];
  shipments: DisplayShipment[];
  timeZone: string;
}) {
  return (
    <section
      className="grid shrink-0"
      style={{
        gridTemplateColumns: `repeat(${docks.length}, minmax(0, 1fr))`,
        gap: "var(--tv-gap)",
      }}
    >
      {docks.map((d) => {
        // The dock's current shipment (BR-52), complete or not: a loaded truck keeps the dock.
        const s = shipments.find((x) => x.dock === d.dock);
        const st = s ? shipmentState(s, timeZone) : { label: "Sin embarque", tone: "idle" as Tone };
        const pct = s && s.total ? Math.round((s.loaded / s.total) * 100) : 0;
        return (
          <div
            key={d.dock}
            className={`flex items-center rounded-card border border-l-[calc(var(--u)*8)] border-line ${TONE[st.tone].edge} ${
              s ? "bg-panel" : "bg-surface-2"
            }`}
            style={{ gap: u(14), padding: `${u(8)} ${u(14)}`, height: u(92) }}
          >
            <span className="shrink-0 text-center leading-none">
              <span className="block font-semibold text-ink-3" style={f("head")}>
                ANDÉN
              </span>
              <span
                className={`tabular block font-bold ${s ? "text-brand" : "text-ink-3"}`}
                style={f("kpi")}
              >
                {d.dock}
              </span>
            </span>
            <span className="flex min-w-0 flex-1 flex-col" style={{ gap: u(5) }}>
              <span
                className={`block truncate font-semibold ${s ? "text-ink" : "text-ink-3"}`}
                style={f("main")}
                title={s?.customer ?? undefined}
              >
                {s ? (s.customer ?? "Sin cliente") : "Disponible"}
              </span>
              <span className="flex items-center" style={{ gap: u(8) }}>
                <span
                  className={`rounded-badge font-semibold whitespace-nowrap ${TONE[st.tone].badge}`}
                  style={{ ...f("sec"), padding: `${u(2)} ${u(8)}` }}
                >
                  {st.label}
                </span>
                {s && s.total > 0 && (
                  <span className="tabular font-semibold whitespace-nowrap" style={f("sec")}>
                    {s.loaded}/{s.total}
                  </span>
                )}
              </span>
              {s && (
                <span
                  className="block overflow-hidden rounded-full bg-surface-2"
                  style={{ height: u(6) }}
                  aria-hidden
                >
                  <span className="block h-full bg-ok" style={{ width: `${pct}%` }} />
                </span>
              )}
            </span>
          </div>
        );
      })}
    </section>
  );
}

// ───────────────────────── Shared pieces ─────────────────────────

function Card({
  title,
  aside,
  pager,
  children,
  className = "",
}: {
  title: ReactNode;
  aside?: ReactNode;
  pager?: { page: number; pages: number } | null;
  children: ReactNode;
  className?: string;
}) {
  return (
    <article
      className={`flex min-h-0 min-w-0 flex-col rounded-card border border-line bg-panel shadow-card ${className}`}
      style={{ padding: `${u(10)} ${u(16)} ${u(12)}`, gap: u(8) }}
    >
      <header className="flex shrink-0 items-center" style={{ gap: u(14), minHeight: u(36) }}>
        <h2 className="font-semibold text-ink" style={f("title")}>
          {title}
        </h2>
        {aside}
        {pager && pager.pages > 1 && (
          <span
            className="tabular ml-auto rounded-badge bg-wait-bg font-semibold text-wait"
            style={{ ...f("sec"), padding: `${u(2)} ${u(10)}` }}
          >
            Página {pager.page + 1} de {pager.pages}
          </span>
        )}
      </header>
      {children}
    </article>
  );
}

function TableHead({ cols, template }: { cols: ReactNode[]; template: string }) {
  return (
    <div
      className="grid shrink-0 items-center border-b-2 border-line font-semibold tracking-wide text-ink-3 uppercase"
      style={{ ...f("head"), gridTemplateColumns: template, gap: u(12), height: u(30) }}
    >
      {cols.map((c, i) => (
        <span key={i} className="min-w-0 whitespace-nowrap">
          {c}
        </span>
      ))}
    </div>
  );
}

/** Pages of a plain list: one row less when paging, for the "Página x de y" line. */
function pagedRows<T>(items: T[], rows: number | null): T[][] {
  if (rows === null) return [[]];
  return items.length > rows ? chunk(items, Math.max(1, rows - 1)) : chunk(items, rows);
}

function PagerLine({
  page,
  pages,
  total,
  unit,
}: {
  page: number;
  pages: number;
  total: number;
  unit: string;
}) {
  if (pages <= 1) return null;
  return (
    <p
      className="tabular absolute inset-x-0 bottom-0 flex items-center justify-center font-semibold whitespace-nowrap text-wait"
      style={{ ...ROW, ...f("sec") }}
    >
      Página {page + 1} de {pages} · {qty(total)} {unit}
    </p>
  );
}

// ───────────────────────── Active shipments ─────────────────────────

const ID_COL = u(290);
/** Carga | número de parte | SO | piezas | estado (after the andén/cliente column). */
const BOX_COLS = `${u(190)} minmax(${u(230)}, 1.3fr) ${u(120)} ${u(90)} minmax(0, 1fr)`;
const SHIP_COLS = `${ID_COL} ${BOX_COLS}`;

/** Rows the group's identification needs (dock + state, customer, shipment + window, progress). */
function idRows(s: DisplayShipment) {
  const customerLines = Math.max(1, Math.ceil((s.customer ?? "Sin cliente").length / 22));
  return 3 + customerLines + (s.originalWindow ? 1 : 0);
}

function ActiveShipments({ data }: { data: Data }) {
  const tz = data.timeZone;
  // Presentation only: a shipment with every box on the truck (server-confirmed) leaves the table;
  // it stays on its dock and in the day's counters. Reopened, it comes back with all its boxes.
  const active = data.shipments.filter((s) => !s.loadComplete).sort((a, b) => a.dock - b.dock);
  const { ref, rows } = useFitRows();
  const pages =
    rows === null
      ? [[]]
      : paginateGroups(
          active.map((s) => ({
            group: s,
            items: s.boxes,
            minRows: idRows(s),
            footerRows: s.next.length ? 1 : 0,
          })),
          rows,
        );
  const page = useRotatingPage(pages.length, PAGE_MS.shipments);
  const segments = pages[Math.min(page, pages.length - 1)] ?? [];
  const pendingBoxes = active.reduce((a, s) => a + (s.total - s.loaded), 0);

  return (
    <Card
      className="flex-1"
      title="Embarques activos"
      aside={
        active.length > 0 && (
          <span className="tabular text-ink-2" style={f("sec")}>
            {active.length} {plural(active.length, "embarque", "embarques")} ·{" "}
            <b className="text-ink">{pendingBoxes}</b>{" "}
            {plural(pendingBoxes, "caja pendiente", "cajas pendientes")}
          </span>
        )
      }
      pager={{ page, pages: pages.length }}
    >
      <TableHead
        template={SHIP_COLS}
        cols={["Andén / cliente", "Carga", "Número de parte", "Shop order", "Piezas", "Estado"]}
      />
      <div ref={ref} className="relative min-h-0 flex-1 overflow-hidden">
        {active.length === 0 ? (
          <p className="flex h-full items-center justify-center text-ink-3" style={f("main")}>
            No hay embarques pendientes de carga
            {data.unscheduledDrafts > 0
              ? ` · ${data.unscheduledDrafts} ${plural(data.unscheduledDrafts, "borrador", "borradores")} sin andén ni ventana`
              : ""}
          </p>
        ) : (
          segments.map((seg) => (
            <ShipmentGroup
              key={`${seg.group.id}-${seg.from}`}
              s={seg.group}
              boxes={seg.items}
              rows={seg.rows}
              continued={!seg.first}
              showNext={seg.last}
              timeZone={tz}
            />
          ))
        )}
      </div>
    </Card>
  );
}

function ShipmentGroup({
  s,
  boxes,
  rows,
  continued,
  showNext,
  timeZone,
}: {
  s: DisplayShipment;
  boxes: DisplayBox[];
  rows: number;
  continued: boolean;
  showNext: boolean;
  timeZone: string;
}) {
  const st = shipmentState(s, timeZone, true);
  const pct = s.total ? Math.round((s.loaded / s.total) * 100) : 0;
  const next = showNext ? s.next[0] : undefined;
  const bodyRows = rows - (next ? 1 : 0);
  return (
    <section className="border-b-2 border-line-strong">
      <div
        className="grid"
        style={{
          gridTemplateColumns: `${ID_COL} minmax(0, 1fr)`,
          gap: u(12),
          height: `calc(var(--tv-row) * ${bodyRows})`,
        }}
      >
        {/* Identification of the truck, once per group (repeated on every page it spans). */}
        <div
          className={`flex flex-col border-l-[calc(var(--u)*6)] bg-surface-2 ${TONE[st.tone].edge}`}
          style={{ padding: `0 ${u(10)}` }}
        >
          <div className="flex items-center" style={{ ...ROW, gap: u(8) }}>
            <span
              className="tabular rounded-control bg-brand font-bold whitespace-nowrap text-brand-ink"
              style={{ ...f("sec"), padding: `${u(2)} ${u(8)}` }}
            >
              ANDÉN {s.dock}
            </span>
            <span
              className={`rounded-badge font-semibold whitespace-nowrap ${TONE[st.tone].badge}`}
              style={{ ...f("sec"), padding: `${u(2)} ${u(8)}` }}
            >
              {st.label}
            </span>
          </div>
          <p
            className="font-bold break-words text-ink"
            style={{ ...f("main"), lineHeight: "var(--tv-row)" }}
          >
            {s.customer ?? "Sin cliente"}
            {continued && (
              <span className="font-normal text-ink-3" style={f("sec")}>
                {" "}
                (continúa)
              </span>
            )}
          </p>
          <p className="tabular flex items-center text-ink-2" style={{ ...ROW, ...f("sec") }}>
            <span className="font-mono font-semibold">{s.number}</span>
            &nbsp;·&nbsp;
            {s.isToday ? "" : `${shortDate(s.windowStart, timeZone)} `}
            {hm(s.windowStart, timeZone)}–{hm(s.windowEnd, timeZone)}
          </p>
          <div className="flex items-center" style={{ ...ROW, gap: u(10) }}>
            <span className="tabular font-semibold whitespace-nowrap" style={f("sec")}>
              {s.loaded}/{s.total} cargadas
            </span>
            <span
              className="flex-1 overflow-hidden rounded-full bg-panel"
              style={{ height: u(8) }}
              aria-hidden
            >
              <span className="block h-full bg-ok" style={{ width: `${pct}%` }} />
            </span>
          </div>
          {s.originalWindow && (
            <p
              className="flex items-center font-semibold whitespace-nowrap text-warn"
              style={{ ...ROW, ...f("sec") }}
            >
              Reprog. · era {hm(s.originalWindow.start, timeZone)}–
              {hm(s.originalWindow.end, timeZone)}
            </p>
          )}
        </div>
        <div className="min-w-0">
          {boxes.length === 0 ? (
            <p className="flex items-center text-ink-3" style={{ ...ROW, ...f("main") }}>
              Sin cajas asignadas todavía
            </p>
          ) : (
            boxes.map((b) => <BoxRow key={b.loadCode} b={b} timeZone={timeZone} />)
          )}
        </div>
      </div>
      {next && (
        <p
          className="tabular flex items-center border-t border-dashed border-line bg-surface-2 whitespace-nowrap text-ink-2"
          style={{ ...ROW, ...f("sec"), padding: `0 ${u(12)}` }}
        >
          <b className="text-ink">Siguiente en andén {s.dock}</b>
          &nbsp;·&nbsp;{next.customer ?? "Sin cliente"}&nbsp;·&nbsp;
          <span className="font-mono">{next.number}</span>&nbsp;·&nbsp;
          {next.date === s.date ? "" : `${shortDate(next.windowStart, timeZone)} `}
          {hm(next.windowStart, timeZone)}&nbsp;·&nbsp;{next.boxes}{" "}
          {plural(next.boxes, "caja", "cajas")}
          {s.next.length > 1 ? ` · y ${s.next.length - 1} más después` : ""}
        </p>
      )}
    </section>
  );
}

function BoxRow({ b, timeZone }: { b: DisplayBox; timeZone: string }) {
  const loaded = !!b.loadedAt;
  const incident = !loaded && b.incident;
  return (
    <div
      className={`grid items-center border-b border-line ${
        loaded ? "bg-ok-bg" : incident ? "bg-hold-bg" : "bg-panel"
      }`}
      style={{ ...ROW, gridTemplateColumns: BOX_COLS, gap: u(12) }}
    >
      <span className="flex items-center" style={{ gap: u(8), paddingLeft: u(4) }}>
        <span
          aria-hidden
          className={`grid shrink-0 place-items-center rounded-badge border-2 font-bold ${
            loaded
              ? "border-ok bg-ok text-white"
              : incident
                ? "border-hold text-hold"
                : "border-ink-3 bg-panel"
          }`}
          style={{ width: u(24), height: u(24), fontSize: u(17), lineHeight: 1 }}
        >
          {loaded ? "✓" : incident ? "!" : ""}
        </span>
        <span className="font-mono font-bold whitespace-nowrap text-ink" style={f("main")}>
          {b.loadCode}
        </span>
      </span>
      <span className="font-mono whitespace-nowrap text-ink" style={f("main")}>
        {b.partNumber}
      </span>
      <span className="tabular whitespace-nowrap text-ink-2" style={f("main")}>
        {b.shopOrder}
      </span>
      <span className="tabular text-right font-semibold whitespace-nowrap" style={f("main")}>
        {qty(b.quantity)}
      </span>
      <span
        className={`line-clamp-2 min-w-0 ${loaded ? "text-ok" : incident ? "font-semibold text-hold" : "text-ink-3"}`}
        style={{ ...f("sec"), lineHeight: 1.05 }}
      >
        {loaded ? `Arriba ${hm(b.loadedAt!, timeZone)}` : incident ? incident : "Pendiente"}
      </span>
    </div>
  );
}

// ───────────────────────── Day summary ─────────────────────────

function DaySummaryCard({ data }: { data: Data }) {
  const d = data.day;
  const kpis: { label: string; value: number; tone: string }[] = [
    { label: "Programados", value: d.scheduled, tone: "text-ink" },
    { label: "Pendientes", value: d.pending, tone: "text-wait" },
    { label: "Carga completa", value: d.loadComplete, tone: "text-ok" },
    { label: "Despachados", value: d.shipped, tone: "text-brand" },
  ];
  return (
    <article
      className="flex shrink-0 items-center rounded-card border border-line bg-panel shadow-card"
      style={{ padding: `${u(8)} ${u(16)}`, gap: u(24), height: u(96) }}
    >
      <div className="shrink-0" style={{ width: u(240) }}>
        <h2 className="font-semibold text-ink" style={f("title")}>
          Embarques del día
        </h2>
        {d.carriedOver > 0 && (
          <p className="font-semibold text-warn" style={f("sec")}>
            + {d.carriedOver} {plural(d.carriedOver, "pendiente", "pendientes")} de días anteriores
          </p>
        )}
      </div>
      <div className="grid flex-1" style={{ gridTemplateColumns: "repeat(4, 1fr)", gap: u(12) }}>
        {kpis.map((k) => (
          <div
            key={k.label}
            className="flex items-baseline border-l border-line whitespace-nowrap"
            style={{ gap: u(10), paddingLeft: u(16) }}
          >
            <span className={`tabular font-bold ${k.tone}`} style={f("kpi")}>
              {k.value}
            </span>
            <span className="text-ink-2" style={f("sec")}>
              {k.label}
            </span>
          </div>
        ))}
      </div>
    </article>
  );
}

// ───────────────────────── Incoming ─────────────────────────

/** Carga | número de parte | destino | estado. */
const IN_COLS = `${u(170)} minmax(0, 1fr) ${u(46)} ${u(172)}`;

function IncomingCard({ data }: { data: Data }) {
  const i = data.incoming;
  const total = i.loads.length;
  const ordered = orderIncoming(i.loads);
  const { ref, rows } = useFitRows();
  const pages = pagedRows(ordered, rows);
  const page = useRotatingPage(pages.length, PAGE_MS.incoming);
  const visible = pages[Math.min(page, pages.length - 1)] ?? [];
  const parts = i.byPartNumber.length;
  return (
    <Card
      title="Próximas llegadas al almacén"
      aside={
        <span className="tabular ml-auto font-bold text-brand" style={f("kpi")}>
          {qty(total)}
          <span className="font-normal text-ink-2" style={f("sec")}>
            {" "}
            {plural(total, "caja", "cajas")}
          </span>
        </span>
      }
    >
      <p
        className="tabular flex shrink-0 items-center text-ink"
        style={{ ...f("sec"), gap: u(16) }}
      >
        <span className="flex items-center" style={{ gap: u(6) }}>
          <span
            aria-hidden
            className="inline-block rounded-badge bg-wait"
            style={{ width: u(12), height: u(12) }}
          />
          <b>{i.ready}</b> {plural(i.ready, "lista para entrar", "listas para entrar")}
        </span>
        <span className="flex items-center" style={{ gap: u(6) }}>
          <span
            aria-hidden
            className="inline-block rounded-badge border-2 border-ink-3"
            style={{ width: u(12), height: u(12) }}
          />
          <b>{i.atLastStep}</b> en su último proceso
        </span>
        <span className="text-ink-3">
          · {parts} {plural(parts, "número de parte", "números de parte")}
        </span>
      </p>
      <TableHead template={IN_COLS} cols={["Carga", "Número de parte", "Dest.", "Estado"]} />
      <div ref={ref} className="relative min-h-0 flex-1 overflow-hidden">
        {total === 0 ? (
          <p className="flex h-full items-center justify-center text-ink-3" style={f("main")}>
            No hay material próximo a llegar
          </p>
        ) : (
          visible.map((l) => <IncomingRow key={l.loadCode} l={l} />)
        )}
        <PagerLine page={page} pages={pages.length} total={total} unit="cajas" />
      </div>
    </Card>
  );
}

function IncomingRow({ l }: { l: IncomingLoad & { runBoxes: number | null } }) {
  const ready = l.stage === "READY";
  return (
    <div
      className={`grid items-center border-b border-line ${ready ? "bg-wait-bg" : "bg-panel"}`}
      style={{ ...ROW, gridTemplateColumns: IN_COLS, gap: u(12) }}
    >
      <span
        className="font-mono font-bold whitespace-nowrap"
        style={{ ...f("main"), paddingLeft: u(6) }}
      >
        {l.loadCode}
      </span>
      <span className="flex min-w-0 items-baseline whitespace-nowrap" style={{ gap: u(8) }}>
        <span
          className={`font-mono ${l.runBoxes === null ? "text-ink-2" : "text-ink"}`}
          style={f("main")}
        >
          {l.partNumber}
        </span>
        {l.runBoxes !== null && l.runBoxes > 1 && (
          <span className="tabular font-semibold text-ink-2" style={f("sec")}>
            ×{l.runBoxes}
          </span>
        )}
      </span>
      <span className="font-semibold" style={f("main")}>
        {l.destination}
      </span>
      <span
        className={`justify-self-start rounded-badge font-semibold whitespace-nowrap ${ready ? "bg-wait text-white" : "text-ink-2"}`}
        style={{ ...f("sec"), padding: `${u(2)} ${u(8)}` }}
      >
        {ready ? "Lista para entrar" : "Último proceso"}
      </span>
    </div>
  );
}

// ───────────────────────── WIP ─────────────────────────

const WIP_COLS = `minmax(0, 1fr) ${u(70)}`;

/** Finishing and machining use this same component: same size, type, rows and paging. */
function WipCard({ name, g }: { name: "acabado" | "maquinado"; g: WipPanel }) {
  const { ref, rows } = useFitRows();
  const pages = pagedRows(g.byPartNumber, rows);
  const page = useRotatingPage(pages.length, PAGE_MS.wip);
  const visible = pages[Math.min(page, pages.length - 1)] ?? [];
  return (
    <Card
      title={
        <span className="block leading-none">
          <span
            className="block font-semibold tracking-wide text-ink-3 uppercase"
            style={f("head")}
          >
            WIP disponible para
          </span>
          <span className="block first-letter:uppercase" style={f("title")}>
            {name}
          </span>
        </span>
      }
      aside={
        <span className="tabular ml-auto text-right leading-none">
          <span className="block font-bold text-brand" style={f("kpi")}>
            {qty(g.boxes)}
          </span>
          <span className="block text-ink-2" style={f("sec")}>
            {plural(g.boxes, "caja", "cajas")}
          </span>
        </span>
      }
    >
      <TableHead
        template={WIP_COLS}
        cols={[
          "Número de parte",
          <span key="c" className="block text-right">
            Cajas
          </span>,
        ]}
      />
      <div ref={ref} className="relative min-h-0 flex-1 overflow-hidden">
        {g.byPartNumber.length === 0 ? (
          <p className="flex h-full items-center justify-center text-ink-3" style={f("main")}>
            Sin material disponible
          </p>
        ) : (
          visible.map((p) => (
            <div
              key={p.partNumber}
              className="grid items-center border-b border-line"
              style={{ ...ROW, gridTemplateColumns: WIP_COLS, gap: u(12) }}
            >
              <span className="font-mono whitespace-nowrap" style={f("main")}>
                {p.partNumber}
              </span>
              <span className="tabular text-right font-semibold" style={f("main")}>
                {qty(p.boxes)}
              </span>
            </div>
          ))
        )}
        <PagerLine page={page} pages={pages.length} total={g.byPartNumber.length} unit="PN" />
      </div>
    </Card>
  );
}
