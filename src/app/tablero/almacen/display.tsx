"use client";

import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import type {
  DisplayBox,
  DisplayShipment,
  DockStatus,
  IncomingLoad,
  WarehouseDisplay as Data,
  WipPanel,
} from "@/application/queries/warehouse-display";
import { AdaptiveList } from "@/ui/adaptive-list";
import { AtlasBrandLockup } from "@/ui/brand";
import { BOX_ROWS, INCOMING_ROWS, PART_ROWS, type ListPlan } from "@/ui/tv-layout";

/**
 * Warehouse TV display (BR-56): a 100" screen at the warehouse entrance for the forklift drivers.
 * Read-only, no interaction, one screen. Sizes are in reference px of 1920×1080 scaled by --u
 * (so 4K shows the same layout twice as sharp). Polls its data every POLL_MS without reloading;
 * when the server cannot be reached it keeps the last good data and says so.
 */

const POLL_MS = 15_000;
/** Data older than this is shown as out of date. */
const STALE_MS = 45_000;

/** Reference px → CSS length. */
const u = (n: number) => `calc(var(--u) * ${n})`;
const fs = (n: number): CSSProperties => ({ fontSize: u(n), lineHeight: 1.15 });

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
  }).format(new Date(iso));
}
function shortDate(iso: string, timeZone: string) {
  return new Intl.DateTimeFormat("es-MX", { timeZone, day: "numeric", month: "short" }).format(
    new Date(iso),
  );
}
const qty = (n: number) => n.toLocaleString("es-MX");

type Tone = "ok" | "wait" | "warn" | "hold" | "done";
const TONE: Record<Tone, { bg: string; text: string; edge: string }> = {
  ok: { bg: "bg-ok-bg", text: "text-ok", edge: "border-l-ok" },
  wait: { bg: "bg-wait-bg", text: "text-wait", edge: "border-l-accent" },
  warn: { bg: "bg-warn-bg", text: "text-warn", edge: "border-l-edge-warning" },
  hold: { bg: "bg-hold-bg", text: "text-hold", edge: "border-l-hold" },
  done: { bg: "bg-surface-2", text: "text-ink-3", edge: "border-l-line-strong" },
};

/** Operational state of a shipment, from real scans (BR-52) and its window (BR-53). */
function shipmentState(s: DisplayShipment, timeZone: string): { label: string; tone: Tone } {
  if (s.total > 0 && s.loaded === s.total)
    return { label: s.printed ? "Listo para salir" : "Todo arriba · falta la hoja", tone: "ok" };
  if (s.loaded > 0) return { label: "Cargando", tone: "wait" };
  if (s.phase === "LATE") return { label: "Fuera de ventana", tone: "hold" };
  if (s.phase === "OPEN") return { label: "En ventana", tone: "warn" };
  return {
    label: s.isToday
      ? `Programado ${hm(s.windowStart, timeZone)}`
      : `Programado ${shortDate(s.windowStart, timeZone)} ${hm(s.windowStart, timeZone)}`,
    tone: "wait",
  };
}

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
        // Keep the last good data on screen; the header shows it is out of date.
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
  const tz = data.timeZone;

  return (
    <main
      className="flex h-dvh flex-col overflow-hidden bg-canvas text-ink"
      style={
        {
          "--u": "min(calc(100vw / 1920), calc(100vh / 1080))",
          padding: u(20),
          gap: u(14),
        } as CSSProperties
      }
    >
      <Header data={data} now={now} lastOk={lastOk} stale={stale} />
      <DockStrip docks={data.docks} shipments={data.shipments} stale={stale} timeZone={tz} />
      <ShipmentGrid data={data} />
      <section
        className="grid shrink-0"
        // Shipments keep ~70% of the screen; with none, the bottom panels get the room.
        style={{
          gridTemplateColumns: "2fr 1fr 1fr",
          gap: u(14),
          height: !data.shipments.length ? "45%" : data.shipments.length >= 4 ? "22%" : "27%",
        }}
      >
        <IncomingPanel data={data} />
        <WipCard title="WIP disponible para acabado" g={data.wip.finishing} />
        <WipCard title="WIP disponible para maquinado" g={data.wip.machining} />
      </section>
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
      style={{ gap: u(24), paddingBottom: u(10) }}
    >
      <span style={{ width: u(190) }}>
        <AtlasBrandLockup width={380} className="w-full" />
      </span>
      <h1 className="font-semibold" style={fs(40)}>
        Almacén
      </h1>
      <span className="text-ink-2 first-letter:uppercase" style={fs(26)}>
        {now ? dayLabel(new Date(now), tz) : ""}
      </span>
      <span className="ml-auto flex items-center" style={{ gap: u(20) }}>
        {stale && (
          <span
            className="rounded-control bg-hold-bg font-semibold text-hold"
            style={{ ...fs(22), padding: `${u(6)} ${u(14)}` }}
          >
            Sin conexión · datos de las {hm(new Date(lastOk), tz)}
          </span>
        )}
        <span className="tabular text-right">
          <span className="block font-semibold" style={fs(44)}>
            {now ? hm(new Date(now), tz) : "—"}
          </span>
          <span
            className={`flex items-center justify-end ${stale ? "text-hold" : "text-ink-3"}`}
            style={{ ...fs(16), gap: u(6) }}
          >
            <span
              aria-hidden
              className={`inline-block rounded-full ${stale ? "bg-hold" : "bg-ok"}`}
              style={{ width: u(10), height: u(10) }}
            />
            Actualizado {hm(new Date(lastOk), tz)}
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
  stale,
  timeZone,
}: {
  docks: DockStatus[];
  shipments: DisplayShipment[];
  stale: boolean;
  timeZone: string;
}) {
  return (
    <section
      className="grid shrink-0"
      style={{ gridTemplateColumns: `repeat(${docks.length}, minmax(0, 1fr))`, gap: u(14) }}
    >
      {docks.map((d) => {
        const s = shipments.find((x) => x.dock === d.dock);
        const st = s
          ? shipmentState(s, timeZone)
          : stale
            ? { label: "Sin dato", tone: "done" as Tone }
            : { label: "Disponible", tone: "done" as Tone };
        const t = TONE[st.tone];
        return (
          <div
            key={d.dock}
            className={`flex items-center rounded-card border border-l-[calc(var(--u)*8)] border-line ${t.edge} ${
              s ? "bg-panel" : "bg-surface-2"
            }`}
            style={{ gap: u(14), padding: `${u(8)} ${u(14)}` }}
          >
            <span className="shrink-0 text-center leading-none">
              <span className="block font-semibold text-ink-3" style={fs(14)}>
                ANDÉN
              </span>
              <span
                className={`tabular block font-bold ${s ? "text-brand" : "text-ink-3"}`}
                style={fs(46)}
              >
                {d.dock}
              </span>
            </span>
            <span className="min-w-0">
              <span
                className={`block font-semibold ${s ? "text-ink" : "text-ink-3"}`}
                style={fs(s ? ((s.customer ?? "").length > 18 ? 19 : 24) : 26)}
              >
                {s ? (s.customer ?? s.number) : st.label}
              </span>
              {s && (
                <span
                  className={`mt-[calc(var(--u)*4)] inline-block rounded-badge font-semibold ${t.bg} ${t.text}`}
                  style={{ ...fs(17), padding: `${u(2)} ${u(8)}` }}
                >
                  {st.label}
                  {s.loaded > 0 && s.loaded < s.total ? ` ${s.loaded}/${s.total}` : ""}
                </span>
              )}
            </span>
          </div>
        );
      })}
    </section>
  );
}

// ───────────────────────── Shipments ─────────────────────────

function ShipmentGrid({ data }: { data: Data }) {
  const n = data.shipments.length;
  if (n === 0) {
    return (
      <section className="flex min-h-0 flex-1 flex-col items-center justify-center rounded-card border border-line bg-panel">
        <p className="font-semibold text-ink-2" style={fs(56)}>
          No hay embarques activos
        </p>
        <p className="text-ink-3" style={{ ...fs(26), marginTop: u(12) }}>
          {data.unscheduledDrafts > 0
            ? `${data.unscheduledDrafts} embarque${data.unscheduledDrafts === 1 ? "" : "s"} en borrador sin andén ni ventana`
            : "Ningún andén tiene un embarque programado"}
        </p>
      </section>
    );
  }
  // Panels share the width equally, ordered by dock; no empty columns between them.
  return (
    <section
      className="grid min-h-0 flex-1"
      style={{ gridTemplateColumns: `repeat(${n}, minmax(0, 1fr))`, gap: u(14) }}
    >
      {data.shipments.map((s) => (
        <ShipmentPanel
          key={s.id}
          s={s}
          timeZone={data.timeZone}
          scale={headerScale(n)}
          wide={n <= 2}
        />
      ))}
    </section>
  );
}

/** Header text shrinks as panels get narrower (the box list adapts on its own). */
function headerScale(n: number) {
  return n <= 2 ? 1 : n === 3 ? 0.85 : n === 4 ? 0.75 : 0.68;
}

function ShipmentPanel({
  s,
  timeZone,
  scale,
  wide,
}: {
  s: DisplayShipment;
  timeZone: string;
  scale: number;
  /** One or two panels: identification and progress share a row (more height for boxes). */
  wide: boolean;
}) {
  const st = shipmentState(s, timeZone);
  const t = TONE[st.tone];
  const pending = s.total - s.loaded;
  const pct = s.total ? Math.round((s.loaded / s.total) * 100) : 0;
  const z = (n: number) => fs(n * scale);
  return (
    <article
      className={`flex min-h-0 min-w-0 flex-col rounded-card border border-t-[calc(var(--u)*6)] border-line bg-panel shadow-card ${t.edge.replace("border-l-", "border-t-")}`}
      style={{ padding: u(14), gap: u(10) }}
    >
      <div
        className={`flex shrink-0 ${wide ? "flex-row items-start" : "flex-col"}`}
        style={{ gap: u(wide ? 28 : 10) }}
      >
        {/* A. Identification */}
        <header className="flex min-w-0 flex-1 items-start" style={{ gap: u(14 * scale) }}>
          <span
            className="shrink-0 rounded-control bg-brand text-center text-brand-ink"
            style={{ padding: `${u(6)} ${u(12 * scale)}` }}
          >
            <span className="block font-semibold opacity-80" style={z(15)}>
              ANDÉN
            </span>
            <span className="tabular block font-bold" style={z(60)}>
              {s.dock}
            </span>
          </span>
          <span className="min-w-0 flex-1">
            <span
              className="block font-bold break-words text-ink"
              // Long names (they wrap, never cut) use a smaller size to leave room for the boxes.
              style={z((s.customer ?? "").length > 22 ? 32 : 40)}
            >
              {s.customer ?? "Sin cliente"}
            </span>
            <span
              className="tabular flex flex-wrap items-center text-ink-2"
              style={{ ...z(20), marginTop: u(4), gap: `${u(4)} ${u(10)}` }}
            >
              <span>
                <span className="font-mono font-semibold">{s.number}</span>
                {" · "}
                {s.isToday ? "" : `${shortDate(s.windowStart, timeZone)} · `}
                {hm(s.windowStart, timeZone)}–{hm(s.windowEnd, timeZone)}
              </span>
              {!wide && (
                <span
                  className={`inline-block rounded-badge font-semibold ${t.bg} ${t.text}`}
                  style={{ ...z(19), padding: `${u(2)} ${u(10)}` }}
                >
                  {st.label}
                </span>
              )}
            </span>
            {s.originalWindow && (
              <span className="block font-semibold text-warn" style={z(17)}>
                Reprogramado · era {hm(s.originalWindow.start, timeZone)}–
                {hm(s.originalWindow.end, timeZone)}
              </span>
            )}
            {wide && (
              <span
                className={`inline-block rounded-badge font-semibold ${t.bg} ${t.text}`}
                style={{ ...z(19), padding: `${u(2)} ${u(10)}`, marginTop: u(6) }}
              >
                {st.label}
              </span>
            )}
          </span>
        </header>

        {/* B. Progress */}
        <div className={wide ? "w-[42%] shrink-0 self-center" : "shrink-0"}>
          <p className="tabular flex flex-wrap items-baseline" style={{ gap: `${u(4)} ${u(16)}` }}>
            <span className="font-bold text-ink" style={z(34)}>
              {s.loaded} de {s.total} cajas cargadas
            </span>
            <span className={`font-semibold ${pending ? "text-ink-2" : "text-ok"}`} style={z(24)}>
              {pending ? `${pending} pendiente${pending === 1 ? "" : "s"}` : "Sin pendientes"}
            </span>
            <span className="text-ink-3" style={z(20)}>
              {qty(s.pieces)} pzs
            </span>
          </p>
          <div
            className="overflow-hidden rounded-full bg-surface-2"
            style={{ height: u(12), marginTop: u(8) }}
            role="img"
            aria-label={`${pct}% cargado`}
          >
            <div className="h-full bg-ok" style={{ width: `${pct}%` }} />
          </div>
        </div>
      </div>

      {/* C. Every box of this truck */}
      {s.total === 0 ? (
        <p className="flex flex-1 items-center justify-center text-ink-3" style={fs(22)}>
          Sin cajas asignadas todavía
        </p>
      ) : (
        <AdaptiveList
          items={s.boxes}
          rows={BOX_ROWS}
          keyOf={(b) => b.loadCode}
          unitLabel="cajas"
          render={(b, plan) => <BoxRow b={b} plan={plan} timeZone={timeZone} />}
        />
      )}

      {s.next.length > 0 && (
        <footer
          className="shrink-0 border-t border-line text-ink-2"
          style={{ ...fs(16), paddingTop: u(6) }}
        >
          Después en este andén:{" "}
          {s.next.map((x, i) => (
            <span key={x.number} className="tabular">
              {i > 0 ? " · " : ""}
              <span className="font-mono font-semibold">{x.number}</span> {x.customer ?? ""}{" "}
              {hm(x.windowStart, timeZone)}
            </span>
          ))}
        </footer>
      )}
    </article>
  );
}

const BOX_FONT = {
  wide: { load: 26, pn: 22, sec: 17, qty: 24, mark: 26 },
  compact: { load: 22, pn: 19, sec: 15, qty: 20, mark: 22 },
  dense: { load: 18, pn: 17, sec: 14, qty: 17, mark: 18 },
} as const;

function BoxRow({ b, plan, timeZone }: { b: DisplayBox; plan: ListPlan; timeZone: string }) {
  const f = BOX_FONT[plan.density];
  const loaded = !!b.loadedAt;
  const cls = loaded
    ? "border-ok/30 bg-ok-bg"
    : b.incident
      ? "border-hold/40 bg-hold-bg"
      : "border-line bg-panel";
  const mark = (
    <span
      aria-hidden
      className={`grid shrink-0 place-items-center rounded-badge border-2 font-bold ${
        loaded
          ? "border-ok bg-ok text-white"
          : b.incident
            ? "border-hold text-hold"
            : "border-ink-3"
      }`}
      style={{ width: u(f.mark), height: u(f.mark), fontSize: u(f.mark * 0.7) }}
    >
      {loaded ? "✓" : b.incident ? "!" : ""}
    </span>
  );
  const state = loaded ? `Arriba ${hm(b.loadedAt!, timeZone)}` : b.incident ? b.incident : null;
  const load = (
    <span className="font-mono font-bold whitespace-nowrap text-ink" style={fs(f.load)}>
      {b.loadCode}
    </span>
  );
  const pn = (
    <span className="font-mono whitespace-nowrap text-ink" style={fs(f.pn)}>
      {b.partNumber}
    </span>
  );
  const so = (
    <span className="whitespace-nowrap text-ink-3" style={fs(f.sec)}>
      SO {b.shopOrder}
    </span>
  );
  const pieces = (
    <span className="tabular ml-auto font-semibold whitespace-nowrap" style={fs(f.qty)}>
      {qty(b.quantity)}
      <span className="font-normal text-ink-3" style={fs(f.sec)}>
        {" "}
        pzs
      </span>
    </span>
  );
  const stateEl = state && (
    <span
      className={`whitespace-nowrap ${loaded ? "text-ok" : "font-semibold text-hold"}`}
      style={fs(f.sec)}
    >
      {state}
    </span>
  );
  return (
    <div
      className={`flex h-full flex-col justify-center rounded-control border ${cls}`}
      style={{ padding: `0 ${u(10)}`, gap: u(2) }}
    >
      {plan.shape === "line" ? (
        <div className="flex items-center" style={{ gap: u(12) }}>
          {mark}
          {load}
          {pn}
          {so}
          {pieces}
          {stateEl && <span style={{ minWidth: 0 }}>{stateEl}</span>}
        </div>
      ) : (
        // Two lines: load + pieces / part number + SO (an incident takes the second line and
        // its SO moves up, so every row keeps load, part number, SO and pieces).
        <>
          <div className="flex items-center" style={{ gap: u(8) }}>
            {mark}
            {load}
            {b.incident && !loaded && so}
            {pieces}
          </div>
          <div className="flex items-center" style={{ gap: u(8) }}>
            {pn}
            {b.incident && !loaded ? stateEl : so}
          </div>
        </>
      )}
    </div>
  );
}

// ───────────────────────── Bottom panels ─────────────────────────

function Card({
  title,
  children,
  aside,
}: {
  title: string;
  children: ReactNode;
  aside?: ReactNode;
}) {
  return (
    <article
      className="flex min-h-0 min-w-0 flex-col rounded-card border border-line bg-panel shadow-card"
      style={{ padding: u(14), gap: u(8) }}
    >
      <h2
        className="flex shrink-0 items-baseline font-semibold text-ink"
        style={{ ...fs(24), gap: u(12) }}
      >
        {title}
        {aside}
      </h2>
      {children}
    </article>
  );
}

function IncomingPanel({ data }: { data: Data }) {
  const i = data.incoming;
  const total = i.loads.length;
  return (
    <Card title="Próximas llegadas al almacén">
      {total === 0 ? (
        <p className="flex flex-1 items-center justify-center text-ink-3" style={fs(24)}>
          No hay material próximo a llegar
        </p>
      ) : (
        <div className="flex min-h-0 flex-1" style={{ gap: u(16) }}>
          <div className="flex shrink-0 flex-col" style={{ width: "20%", gap: u(6) }}>
            <p className="tabular leading-none">
              <span className="font-bold text-brand" style={fs(54)}>
                {total}
              </span>{" "}
              <span className="text-ink-2" style={fs(22)}>
                caja{total === 1 ? "" : "s"}
              </span>
            </p>
            <p className="tabular text-ink" style={fs(19)}>
              <b>{i.ready}</b> lista{i.ready === 1 ? "" : "s"} para entrar
            </p>
            <p className="tabular text-ink" style={fs(19)}>
              <b>{i.atLastStep}</b> en su último proceso
            </p>
            <p className="text-ink-3" style={fs(16)}>
              Todas FG · una carga = una caja
            </p>
          </div>
          <div
            className="flex shrink-0 flex-col border-l border-line"
            style={{ width: "24%", paddingLeft: u(12) }}
          >
            <p className="font-semibold text-ink-2" style={{ ...fs(16), marginBottom: u(4) }}>
              Por número de parte
            </p>
            <AdaptiveList
              items={i.byPartNumber}
              rows={PART_ROWS}
              keyOf={(p) => p.partNumber}
              unitLabel="números de parte"
              render={(p, plan) => <PartRow pn={p.partNumber} boxes={p.boxes} plan={plan} />}
            />
          </div>
          <div className="flex min-w-0 flex-1 flex-col">
            <AdaptiveList
              items={i.loads}
              rows={INCOMING_ROWS}
              keyOf={(l) => l.loadCode}
              unitLabel="cargas"
              render={(l, plan) => <IncomingRow l={l} plan={plan} />}
            />
          </div>
        </div>
      )}
    </Card>
  );
}

const PART_FONT = { wide: 20, compact: 18, dense: 16 } as const;

function IncomingRow({ l, plan }: { l: IncomingLoad; plan: ListPlan }) {
  const f = PART_FONT[plan.density];
  const ready = l.stage === "READY";
  const load = (
    <span className="font-mono font-bold whitespace-nowrap" style={fs(f)}>
      {l.loadCode}
    </span>
  );
  const pn = (
    <span className="font-mono whitespace-nowrap" style={fs(f)}>
      {l.partNumber}
    </span>
  );
  const stage = (
    <span className="ml-auto whitespace-nowrap text-ink-2" style={fs(f * 0.8)}>
      {l.destination} · {ready ? "Lista para entrar" : "Último proceso"}
    </span>
  );
  return (
    <div
      className={`flex h-full flex-col justify-center rounded-control border ${ready ? "border-accent/40 bg-wait-bg" : "border-line bg-panel"}`}
      style={{ padding: `0 ${u(10)}` }}
    >
      {plan.shape === "line" ? (
        <div className="flex items-center" style={{ gap: u(10) }}>
          {load}
          {pn}
          {stage}
        </div>
      ) : (
        <>
          <div className="flex items-center" style={{ gap: u(10) }}>
            {load}
            {stage}
          </div>
          {pn}
        </>
      )}
    </div>
  );
}

function PartRow({ pn, boxes, plan }: { pn: string; boxes: number; plan: ListPlan }) {
  const f = PART_FONT[plan.density];
  return (
    <div className="flex h-full items-center border-b border-line" style={{ gap: u(10) }}>
      <span className="font-mono whitespace-nowrap" style={fs(f)}>
        {pn}
      </span>
      <span className="tabular ml-auto font-semibold whitespace-nowrap" style={fs(f)}>
        {qty(boxes)}
        <span className="font-normal text-ink-3" style={fs(f * 0.8)}>
          {" "}
          caja{boxes === 1 ? "" : "s"}
        </span>
      </span>
    </div>
  );
}

/** Finishing and machining use this same component: same size, color and hierarchy. */
function WipCard({ title, g }: { title: string; g: WipPanel }) {
  return (
    <Card title={title}>
      <p className="tabular shrink-0 leading-none">
        <span className="font-bold text-brand" style={fs(48)}>
          {qty(g.boxes)}
        </span>{" "}
        <span className="text-ink-2" style={fs(20)}>
          caja{g.boxes === 1 ? "" : "s"} disponible{g.boxes === 1 ? "" : "s"}
        </span>
      </p>
      {g.boxes === 0 ? (
        <p className="flex flex-1 items-center justify-center text-ink-3" style={fs(20)}>
          Sin material disponible
        </p>
      ) : (
        <AdaptiveList
          items={g.byPartNumber}
          rows={PART_ROWS}
          keyOf={(p) => p.partNumber}
          unitLabel="números de parte"
          render={(p, plan) => <PartRow pn={p.partNumber} boxes={p.boxes} plan={plan} />}
        />
      )}
    </Card>
  );
}
