"use client";

import { useEffect, useRef, useState, type CSSProperties } from "react";
import type { DockBoard } from "@/application/dock";
import { AdaptiveList } from "@/ui/adaptive-list";
import { AtlasBrandLockup } from "@/ui/brand";
import type { Density, RowMetrics } from "@/ui/tv-layout";

/**
 * Dock TV (BR-52, redesign 2026-12-16): one per dock, read from a distance, no interaction.
 * Header and progress always visible; the boxes of the truck below, laid out by how many there are
 * (≤8 one column, 9–24 two columns, more: pending 65 % paginated every 12 s + last confirmed 35 %).
 * Polls every POLL_MS without reloading; green flash on every new scan, red full-screen alert on a
 * box refused for this truck; paging pauses during alerts.
 */

const POLL_MS = 3_000;
const STALE_MS = 15_000;
const PAGE_MS = 12_000;
const OK_FLASH_MS = 5_000;
const WRONG_MS = 8_000;

type Item = NonNullable<DockBoard["current"]>["items"][number];

const u = (n: number) => `calc(var(--u) * ${n})`;
const fs = (n: number): CSSProperties => ({ fontSize: u(n), lineHeight: 1.15 });
const qty = (n: number) => n.toLocaleString("es-MX");
function hm(iso: string | number | Date, timeZone: string) {
  return new Intl.DateTimeFormat("es-MX", {
    timeZone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(new Date(iso));
}
function dayShort(iso: string, timeZone: string) {
  return new Intl.DateTimeFormat("es-MX", { timeZone, day: "numeric", month: "short" }).format(
    new Date(iso),
  );
}
/** "45 min" / "1 h 05 min". */
function span(ms: number) {
  const m = Math.max(0, Math.round(ms / 60_000));
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, "0")} min`;
}

export function DockDisplay({ initial, k }: { initial: DockBoard; k: string | null }) {
  const [data, setData] = useState(initial);
  const [lastOk, setLastOk] = useState(() => new Date(initial.generatedAt).getTime());
  const [now, setNow] = useState<number | null>(null);
  const [flash, setFlash] = useState<{ items: Item[]; until: number } | null>(null);
  const [wrong, setWrong] = useState<{
    scan: DockBoard["wrongScans"][number];
    until: number;
  } | null>(null);
  const seenLoaded = useRef(
    new Set(initial.current?.items.filter((i) => i.loadedAt).map((i) => i.loadCode)),
  );
  const seenWrong = useRef(new Set(initial.wrongScans.map((w) => w.id)));

  useEffect(() => {
    const tick = () => setNow(Date.now());
    tick();
    const clock = setInterval(tick, 1_000);
    let alive = true;
    const poll = async () => {
      try {
        const res = await fetch(
          `/tablero/anden/${initial.dock}/datos${k ? `?k=${encodeURIComponent(k)}` : ""}`,
          { cache: "no-store" },
        );
        if (!res.ok) throw new Error(String(res.status));
        const next = (await res.json()) as DockBoard;
        if (!alive) return;
        const fresh = (next.current?.items ?? []).filter(
          (i) => i.loadedAt && !seenLoaded.current.has(i.loadCode),
        );
        for (const i of fresh) seenLoaded.current.add(i.loadCode);
        if (fresh.length) setFlash({ items: fresh, until: Date.now() + OK_FLASH_MS });
        const newWrong = next.wrongScans.find((w) => !seenWrong.current.has(w.id));
        for (const w of next.wrongScans) seenWrong.current.add(w.id);
        if (newWrong) setWrong({ scan: newWrong, until: Date.now() + WRONG_MS });
        setData(next);
        setLastOk(Date.now());
      } catch {
        // Keep the last good data; the header says it is out of date.
      }
    };
    const t = setInterval(poll, POLL_MS);
    return () => {
      alive = false;
      clearInterval(clock);
      clearInterval(t);
    };
  }, [initial.dock, k]);

  const tz = data.timeZone;
  const stale = now !== null && now - lastOk > STALE_MS;
  const showFlash = flash && now !== null && now < flash.until ? flash : null;
  const showWrong = wrong && now !== null && now < wrong.until ? wrong : null;
  const s = data.current;

  return (
    <main
      className="relative flex h-dvh flex-col overflow-hidden bg-canvas text-ink"
      style={
        {
          "--u": "min(calc(100vw / 1920), calc(100vh / 1080))",
          padding: u(18),
          gap: u(12),
        } as CSSProperties
      }
    >
      <Header data={data} now={now} lastOk={lastOk} stale={stale} />
      {s ? (
        <>
          <Progress s={s} />
          <Groups s={s} />
          <LoadList s={s} timeZone={tz} paused={!!showWrong} />
        </>
      ) : (
        <Empty data={data} />
      )}
      {showFlash && <OkFlash items={showFlash.items} />}
      {showWrong && <WrongAlert scan={showWrong.scan} />}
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
  data: DockBoard;
  now: number | null;
  lastOk: number;
  stale: boolean;
}) {
  const s = data.current;
  const tz = data.timeZone;
  const total = s?.items.length ?? 0;
  const loaded = s ? s.items.filter((i) => i.loadedAt).length : 0;
  const complete = total > 0 && loaded === total;

  let countdown: { text: string; cls: string } | null = null;
  if (s && now !== null && !complete) {
    const start = new Date(s.windowStart).getTime();
    const end = new Date(s.windowEnd).getTime();
    countdown =
      now < start
        ? { text: `Inicia en ${span(start - now)}`, cls: "bg-surface-2 text-ink-2" }
        : now <= end
          ? { text: `Quedan ${span(end - now)}`, cls: "bg-wait-bg text-wait" }
          : { text: `Vencida hace ${span(now - end)}`, cls: "bg-hold text-white" };
  }
  const status = !s
    ? null
    : complete
      ? { label: "Carga completa", cls: "bg-ok-bg text-ok" }
      : loaded > 0
        ? { label: "Cargando", cls: "bg-brand text-brand-ink" }
        : s.phase === "OPEN"
          ? { label: "En ventana", cls: "bg-brand text-brand-ink" }
          : s.phase === "LATE"
            ? { label: "Fuera de ventana", cls: "bg-hold text-white" }
            : { label: "Por iniciar", cls: "bg-surface-2 text-ink-2" };

  return (
    <header className="flex shrink-0 items-stretch" style={{ gap: u(22) }}>
      <div
        className="flex flex-col items-center justify-center rounded-card bg-brand text-brand-ink"
        style={{ padding: `${u(6)} ${u(30)}` }}
      >
        <span className="font-semibold tracking-widest uppercase" style={fs(24)}>
          Andén
        </span>
        <span className="tabular leading-none font-bold" style={fs(112)}>
          {data.dock}
        </span>
      </div>
      <div className="flex min-w-0 flex-1 flex-col justify-center" style={{ gap: u(6) }}>
        <span className="font-semibold text-ink-3 uppercase" style={fs(20)}>
          Cliente
        </span>
        <span
          className="font-bold break-words"
          style={fs(s && (s.customer ?? "").length > 26 ? 46 : 58)}
        >
          {s ? (s.customer ?? "Sin cliente capturado") : "Sin embarque programado"}
        </span>
        {s && (
          <span
            className="tabular flex flex-wrap items-center"
            style={{ ...fs(26), gap: `${u(6)} ${u(16)}` }}
          >
            <span className="font-mono font-semibold">{s.number}</span>
            <span>
              Ventana{" "}
              <b style={fs(34)}>
                {!s.isToday && `${dayShort(s.windowStart, tz)} · `}
                {hm(s.windowStart, tz)}–{hm(s.windowEnd, tz)}
              </b>
            </span>
            {status && (
              <span
                className={`rounded-badge font-semibold ${status.cls}`}
                style={{ padding: `${u(3)} ${u(12)}` }}
              >
                {status.label}
              </span>
            )}
            {s.originalWindow && (
              <span
                className="rounded-badge bg-warn-bg font-semibold text-warn"
                style={{ padding: `${u(3)} ${u(12)}` }}
              >
                Reprogramado · antes {hm(s.originalWindow.start, tz)}–{hm(s.originalWindow.end, tz)}
              </span>
            )}
          </span>
        )}
      </div>
      {countdown && (
        <div
          className={`tabular flex shrink-0 flex-col items-center justify-center rounded-card font-bold ${countdown.cls}`}
          style={{ padding: `${u(8)} ${u(26)}` }}
        >
          <span className="font-semibold opacity-80" style={fs(18)}>
            Ventana de atención
          </span>
          <span style={fs(40)}>{countdown.text}</span>
        </div>
      )}
      <div className="flex shrink-0 flex-col items-end justify-between">
        <span style={{ width: u(160) }}>
          <AtlasBrandLockup width={320} className="w-full" />
        </span>
        <span className="tabular text-right">
          <span className="block font-semibold" style={fs(40)}>
            {now !== null ? hm(now, tz) : "—"}
          </span>
          <span
            className={`flex items-center justify-end font-semibold ${stale ? "text-hold" : "text-ink-3"}`}
            style={{ ...fs(16), gap: u(6) }}
          >
            <span
              aria-hidden
              className={`inline-block rounded-full ${stale ? "bg-hold" : "bg-ok"}`}
              style={{ width: u(10), height: u(10) }}
            />
            {stale ? "Sin conexión · datos de las " : "Actualizado "}
            {hm(lastOk, tz)}
          </span>
        </span>
      </div>
    </header>
  );
}

// ───────────────────────── Progress (the only summary) ─────────────────────────

function Progress({ s }: { s: NonNullable<DockBoard["current"]> }) {
  const total = s.items.length;
  const loaded = s.items.filter((i) => i.loadedAt).length;
  const pending = total - loaded;
  const pct = total ? Math.round((loaded / total) * 100) : 0;
  const pieces = s.items.reduce((a, i) => a + i.quantity, 0);
  const piecesLoaded = s.items.filter((i) => i.loadedAt).reduce((a, i) => a + i.quantity, 0);
  const complete = total > 0 && pending === 0;
  return (
    <section
      className={`flex shrink-0 flex-col rounded-card border ${complete ? "border-ok bg-ok-bg" : "border-line bg-panel"}`}
      style={{ padding: `${u(10)} ${u(22)}`, gap: u(8) }}
    >
      <div className="tabular flex flex-wrap items-baseline" style={{ gap: `${u(4)} ${u(24)}` }}>
        <span className="font-bold" style={fs(52)}>
          {loaded} de {total} cajas — {pct} %
        </span>
        <span className="text-ink-2" style={fs(28)}>
          <b className={pending ? "text-ink" : "text-ok"}>
            {pending ? `${pending} pendiente${pending === 1 ? "" : "s"}` : "Sin pendientes"}
          </b>{" "}
          · {qty(piecesLoaded)} de {qty(pieces)} piezas
        </span>
        {complete && (
          <span className="ml-auto font-bold text-ok" style={fs(32)}>
            {s.confirmationPrintedAt
              ? "✓ Carga completa y hoja impresa · lista para cerrar"
              : "✓ Carga completa · falta imprimir la hoja"}
          </span>
        )}
      </div>
      <div className="overflow-hidden rounded-full bg-surface-2" style={{ height: u(22) }}>
        <div
          className={`h-full rounded-full transition-[width] duration-500 ${complete ? "bg-ok" : "bg-brand"}`}
          style={{ width: `${pct}%` }}
        />
      </div>
    </section>
  );
}

// ───────────────────────── SO + PN groups ─────────────────────────

const GROUP_ROWS: Record<Density, RowMetrics> = {
  wide: { line: 44, stacked: 44, minLine: 620, minStacked: 620 },
  compact: { line: 38, stacked: 38, minLine: 520, minStacked: 520 },
  dense: { line: 32, stacked: 32, minLine: 450, minStacked: 450 },
};

function Groups({ s }: { s: NonNullable<DockBoard["current"]> }) {
  if (s.content.length === 0) return null;
  // One row of groups when they fit, else two rows (+ the pager line when paging).
  const rows = s.content.length <= 3 ? 1 : 2;
  const pager = s.content.length > 6 ? 30 : 0;
  return (
    <section className="flex shrink-0" style={{ height: u(rows * 46 + pager) }}>
      <AdaptiveList
        items={s.content}
        rows={GROUP_ROWS}
        keyOf={(g) => `${g.shopOrder}|${g.partNumber}`}
        unitLabel="grupos SO/PN"
        render={(g, plan) => {
          const f = plan.density === "wide" ? 21 : plan.density === "compact" ? 19 : 17;
          return (
            <div
              className={`tabular flex h-full items-center rounded-control border ${g.loaded === g.boxes ? "border-ok bg-ok-bg" : "border-line-strong bg-panel"}`}
              style={{ ...fs(f), gap: u(8), padding: `0 ${u(12)}` }}
            >
              <span className="text-ink-3">SO</span>
              <b className="whitespace-nowrap">{g.shopOrder}</b>
              <span className="text-ink-3">PN</span>
              <b className="font-mono whitespace-nowrap">{g.partNumber}</b>
              <span className="ml-auto whitespace-nowrap">
                <b>
                  {g.loaded}/{g.boxes}
                </b>
                {plan.density === "wide" ? ` ${g.boxes === 1 ? "caja" : "cajas"}` : ""}
              </span>
            </div>
          );
        }}
      />
    </section>
  );
}

// ───────────────────────── Boxes ─────────────────────────

/** Column template shared by the header row and every box row. */
const COLS = (mark: number) => `${u(mark)} 1.2fr 1.45fr 1fr 0.75fr 0.6fr`;

function LoadList({
  s,
  timeZone,
  paused,
}: {
  s: NonNullable<DockBoard["current"]>;
  timeZone: string;
  paused: boolean;
}) {
  const pending = s.items.filter((i) => !i.loadedAt);
  const loaded = s.items
    .filter((i) => i.loadedAt)
    .sort((a, b) => b.loadedAt!.localeCompare(a.loadedAt!));
  const n = s.items.length;
  if (n === 0) {
    return (
      <p
        className="flex flex-1 items-center justify-center rounded-card border border-line bg-panel text-ink-3"
        style={fs(32)}
      >
        Este embarque aún no tiene cajas planeadas.
      </p>
    );
  }
  if (n > 24 && pending.length > 0) {
    // Pending first (65 %, paginated), the latest confirmed beside them (35 %).
    return (
      <section className="flex min-h-0 flex-1" style={{ gap: u(12) }}>
        <Pane title={`Pendientes · ${pending.length}`} className="w-[65%]">
          <Paged items={pending} columns={2} rowRef={50} timeZone={timeZone} paused={paused} />
        </Pane>
        <Pane title={`Últimas confirmadas · ${loaded.length} de ${n}`} className="w-[35%]">
          <Paged items={loaded} columns={1} rowRef={44} timeZone={timeZone} paused latestOnly />
        </Pane>
      </section>
    );
  }
  // ≤8: one column, big rows. 9–24: two columns. All boxes, pending first.
  const ordered = [...pending, ...[...loaded].reverse()];
  return (
    <Pane className="flex-1">
      <Paged
        items={ordered}
        columns={n <= 8 ? 1 : 2}
        rowRef={n <= 8 ? 120 : 62}
        rowsWanted={n <= 8 ? n : Math.ceil(n / 2)}
        fill={n <= 8}
        timeZone={timeZone}
        paused={paused}
      />
    </Pane>
  );
}

function Pane({
  title,
  className,
  children,
}: {
  title?: string;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <div
      className={`flex min-h-0 flex-col rounded-card border border-line bg-panel ${className ?? ""}`}
      style={{ padding: u(10), gap: u(6) }}
    >
      {title && (
        <h2 className="shrink-0 font-semibold text-ink-2" style={fs(22)}>
          {title}
        </h2>
      )}
      {children}
    </div>
  );
}

/**
 * Lays rows out in `columns` columns at about `rowRef` reference px per row (never below the
 * legible minimum); when they do not all fit, pages rotate every PAGE_MS (paused during alerts,
 * and not restarted by data refreshes). `latestOnly` shows the first page only (most recent).
 */
function Paged({
  items,
  columns,
  rowRef,
  fill = false,
  timeZone,
  paused,
  latestOnly = false,
  rowsWanted,
}: {
  items: Item[];
  columns: number;
  rowRef: number;
  fill?: boolean;
  timeZone: string;
  paused: boolean;
  latestOnly?: boolean;
  /** Rows a column should show at once: rows shrink (never below MIN_ROW) to fit them all. */
  rowsWanted?: number;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState<{ h: number; unit: number } | null>(null);
  const [page, setPage] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => {
      const unit = Math.min(window.innerWidth / 1920, window.innerHeight / 1080);
      setBox({ h: e.contentRect.height, unit });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const HEADER = 34;
  const MIN_ROW = 44;
  const avail = box ? box.h - HEADER * box.unit : 0;
  const ref1 = box && rowsWanted ? Math.min(rowRef, avail / box.unit / rowsWanted) : rowRef;
  const perCol = box ? Math.max(1, Math.floor(avail / (Math.max(MIN_ROW, ref1) * box.unit))) : 1;
  // Few rows: let them grow to fill the pane (one column only).
  const rows = fill && box ? Math.max(1, Math.min(perCol, items.length)) : perCol;
  const rowH = box
    ? fill
      ? Math.min(140 * box.unit, avail / rows)
      : Math.max(MIN_ROW, ref1) * box.unit
    : 0;
  const pageSize = rows * columns;
  const pages = latestOnly ? 1 : Math.max(1, Math.ceil(items.length / pageSize));
  const current = page % pages;
  useEffect(() => {
    if (pages <= 1 || paused) return;
    const t = setInterval(() => setPage((p) => p + 1), PAGE_MS);
    return () => clearInterval(t);
  }, [pages, paused]);
  const visible = items.slice(current * pageSize, current * pageSize + pageSize);
  const scale = box ? rowH / box.unit / 62 : 1;
  const f = (n: number) => fs(Math.max(18, Math.min(n * scale, n * 1.7)));
  const mark = Math.max(26, Math.min(56, 34 * scale));

  return (
    <div ref={ref} className="flex min-h-0 flex-1 flex-col">
      {box && (
        <>
          <div
            className="grid shrink-0"
            style={{
              gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`,
              columnGap: u(14),
              height: u(HEADER),
            }}
          >
            {Array.from({ length: Math.min(columns, Math.max(1, visible.length)) }, (_, c) => (
              <div
                key={c}
                className="grid items-end border-b-2 border-line-strong font-semibold text-ink-3 uppercase"
                style={{
                  gridTemplateColumns: COLS(mark),
                  columnGap: u(12),
                  ...fs(15),
                  paddingBottom: u(4),
                  paddingInline: u(10),
                }}
              >
                <span />
                <span>Carga</span>
                <span>Número de parte</span>
                <span>Shop Order</span>
                <span className="text-right">Piezas</span>
                <span className="text-right">Hora</span>
              </div>
            ))}
          </div>
          <div
            className="grid min-h-0 flex-1"
            style={{
              gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`,
              gridTemplateRows: `repeat(${rows}, ${rowH}px)`,
              gridAutoFlow: "column",
              columnGap: u(14),
            }}
          >
            {visible.map((i) => {
              const ok = !!i.loadedAt;
              return (
                <div
                  key={i.loadCode}
                  className={`grid items-center border-b border-line ${ok ? "bg-ok-bg" : "bg-panel"}`}
                  style={{
                    gridTemplateColumns: COLS(mark),
                    columnGap: u(12),
                    paddingInline: u(10),
                  }}
                >
                  <span
                    aria-label={ok ? "arriba" : "pendiente"}
                    className={`flex items-center justify-center rounded-[6px] border-[3px] leading-none font-bold ${ok ? "border-ok bg-ok text-white" : "border-line-strong bg-panel"}`}
                    style={{ width: u(mark), height: u(mark), fontSize: u(mark * 0.7) }}
                  >
                    {ok ? "✓" : ""}
                  </span>
                  <span className="font-mono font-bold whitespace-nowrap" style={f(30)}>
                    {i.loadCode}
                  </span>
                  <span className="font-mono whitespace-nowrap" style={f(26)}>
                    {i.partNumber}
                  </span>
                  <span className="whitespace-nowrap text-ink-2" style={f(22)}>
                    {i.shopOrder}
                  </span>
                  <span
                    className="tabular text-right font-semibold whitespace-nowrap"
                    style={f(26)}
                  >
                    {qty(i.quantity)}
                  </span>
                  <span className="tabular text-right whitespace-nowrap text-ok" style={f(20)}>
                    {ok ? hm(i.loadedAt!, timeZone) : ""}
                  </span>
                </div>
              );
            })}
          </div>
          {pages > 1 && (
            <p
              className="tabular shrink-0 text-center font-semibold text-ink-2"
              style={{ ...fs(18), paddingTop: u(4) }}
            >
              Página {current + 1} de {pages} · {items.length} cajas
            </p>
          )}
        </>
      )}
    </div>
  );
}

// ───────────────────────── States and alerts ─────────────────────────

function Empty({ data }: { data: DockBoard }) {
  const c = data.lastShipped;
  return (
    <section
      className="flex flex-1 flex-col items-center justify-center rounded-card border border-line bg-panel"
      style={{ gap: u(14) }}
    >
      {c ? (
        <>
          <p
            className="rounded-card bg-surface-2 font-bold text-ink-2"
            style={{ ...fs(52), padding: `${u(10)} ${u(30)}` }}
          >
            Embarque cerrado
          </p>
          <p className="text-ink-2" style={fs(32)}>
            <span className="font-mono font-semibold">{c.number}</span>
            {c.customer ? ` · ${c.customer}` : ""}
            {c.shippedAt ? ` · salió ${hm(c.shippedAt, data.timeZone)}` : ""}
          </p>
          <p className="text-ink-3" style={fs(26)}>
            No hay más embarques programados en este andén.
          </p>
        </>
      ) : (
        <p className="font-semibold text-ink-2" style={fs(44)}>
          No hay embarques programados en este andén.
        </p>
      )}
    </section>
  );
}

function OkFlash({ items }: { items: Item[] }) {
  const last = items[items.length - 1];
  return (
    <div
      role="status"
      className="pointer-events-none absolute inset-x-0 top-0 z-10 flex justify-center"
      style={{ paddingTop: u(14) }}
    >
      <div
        className="rounded-card bg-ok font-bold text-white shadow-float"
        style={{ ...fs(40), padding: `${u(14)} ${u(34)}` }}
      >
        ✓ <span className="font-mono">{last.loadCode}</span> arriba del camión
        {items.length > 1 ? ` (+${items.length - 1})` : ""}
      </div>
    </div>
  );
}

function WrongAlert({ scan }: { scan: DockBoard["wrongScans"][number] }) {
  return (
    <div
      role="alert"
      className="absolute inset-0 z-20 flex flex-col items-center justify-center bg-hold text-white"
      style={{ gap: u(20) }}
    >
      <p className="font-bold" style={fs(120)}>
        ✕ NO SUBIR AL CAMIÓN
      </p>
      <p className="font-mono font-bold" style={fs(72)}>
        {scan.loadCode}
      </p>
      <p className="font-semibold" style={fs(40)}>
        No pertenece al embarque {scan.shipmentNumber}
      </p>
    </div>
  );
}
