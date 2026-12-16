"use client";

import type { LucideIcon } from "lucide-react";
import {
  Check,
  CircleCheck,
  CircleDashed,
  CircleDot,
  CircleMinus,
  ListTree,
  Minus,
  OctagonMinus,
  RotateCcw,
  Route,
  Truck,
  Warehouse,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { cx, table, tabItem } from "./kit";
import { formatDateTime, formatMinutes, formatQty } from "./format";
import {
  labelMode,
  neighbours,
  type RouteModel,
  type RouteNode,
  type RouteNodeStatus,
} from "./load-route";

/** Load context the route cards need (states as stored, plain strings). */
export type RouteContext = {
  quality: string;
  workflow: string;
  holdReasons: string[];
  /** Where its warehouse box is ("G12"), when known. */
  place: string | null;
};

const STATUS_TEXT: Record<RouteNode["type"], Record<RouteNodeStatus, string>> = {
  PROCESS: {
    COMPLETED: "Completado",
    IN_PROCESS: "Actual",
    PENDING: "Pendiente",
    SKIPPED: "Omitido",
  },
  ENTRY: {
    COMPLETED: "Entrada confirmada",
    IN_PROCESS: "Por confirmar entrada",
    PENDING: "Pendiente",
    SKIPPED: "Omitido",
  },
  SHIP: {
    COMPLETED: "Subida al camión",
    IN_PROCESS: "Actual",
    PENDING: "Pendiente: escaneo en el andén",
    SKIPPED: "Omitido",
  },
};

const STATUS_ICON: Record<RouteNodeStatus, LucideIcon> = {
  COMPLETED: CircleCheck,
  IN_PROCESS: CircleDot,
  PENDING: CircleDashed,
  SKIPPED: CircleMinus,
};

const STATUS_TONE: Record<RouteNodeStatus, string> = {
  COMPLETED: "text-ok",
  IN_PROCESS: "text-brand",
  PENDING: "text-ink-3",
  SKIPPED: "text-ink-3",
};

function nodeTitle(n: RouteNode): string {
  return `${n.position !== null ? `${n.position}. ${n.code} ` : ""}${n.name}${n.rework ? " · RETRABAJO" : ""} — ${STATUS_TEXT[n.type][n.status]}`;
}

function StatusText({ node, className }: { node: RouteNode; className?: string }) {
  const Icon = STATUS_ICON[node.status];
  return (
    <span
      className={cx(
        "inline-flex items-center gap-1 font-semibold",
        STATUS_TONE[node.status],
        className,
      )}
    >
      <Icon size={14} aria-hidden className="shrink-0" />
      {STATUS_TEXT[node.type][node.status]}
    </span>
  );
}

export function LoadRouteView({ model, context }: { model: RouteModel; context: RouteContext }) {
  const [tab, setTab] = useState<"summary" | "detail">("summary");
  const fallback =
    model.focusKey ??
    model.nodes.filter((n) => n.status === "COMPLETED").at(-1)?.key ??
    model.nodes[0]?.key ??
    null;
  const [selectedKey, setSelectedKey] = useState<string | null>(fallback);
  const selected = model.nodes.find((n) => n.key === selectedKey) ?? null;

  return (
    <div className="flex flex-col">
      <div
        role="tablist"
        aria-label="Vista de la ruta"
        className="flex h-10 items-stretch gap-4 border-b border-line px-3"
      >
        <button
          role="tab"
          aria-selected={tab === "summary"}
          onClick={() => setTab("summary")}
          className={tabItem(tab === "summary")}
        >
          <Route size={15} aria-hidden /> Resumen visual
        </button>
        <button
          role="tab"
          aria-selected={tab === "detail"}
          onClick={() => setTab("detail")}
          className={tabItem(tab === "detail")}
        >
          <ListTree size={15} aria-hidden /> Detalle completo
        </button>
        <ProgressText model={model} />
      </div>

      <div role="tabpanel" className="flex flex-col gap-3 p-3">
        {tab === "summary" ? (
          <>
            <RouteStrip
              model={model}
              context={context}
              selectedKey={selectedKey}
              onSelect={setSelectedKey}
            />
            <FocusCards
              model={model}
              context={context}
              selectedKey={selectedKey}
              onSelect={setSelectedKey}
            />
          </>
        ) : (
          <RouteTable model={model} selectedKey={selectedKey} onSelect={setSelectedKey} />
        )}
        {selected && <NodeDetail node={selected} focus={selected.key === model.focusKey} />}
      </div>
    </div>
  );
}

function ProgressText({ model }: { model: RouteModel }) {
  const { done, total, skipped, percent } = model.progress;
  return (
    <div
      className="ml-auto hidden min-w-0 items-center gap-2 text-xs text-ink-3 sm:flex"
      title="Avance por pasos: cuenta solo procesos productivos (no la entrada a almacén ni SHIP)."
    >
      <span className="truncate">
        Avance por pasos:{" "}
        <b className="tabular text-ink">
          {done} de {total}
        </b>{" "}
        procesos completados · <b className="tabular text-ink">{percent} %</b>
        {skipped > 0 && ` · ${skipped} omitido${skipped === 1 ? "" : "s"}`}
      </span>
      <span className="h-1.5 w-20 shrink-0 overflow-hidden rounded-full bg-surface-2" aria-hidden>
        <span className="block h-full bg-ok" style={{ width: `${percent}%` }} />
      </span>
    </div>
  );
}

/* ───────────── summary: connected nodes ───────────── */

const MIN_WIDTH = { name: 104, code: 76, number: 44 } as const;

function RouteStrip({
  model,
  context,
  selectedKey,
  onSelect,
}: {
  model: RouteModel;
  context: RouteContext;
  selectedKey: string | null;
  onSelect: (k: string) => void;
}) {
  const { nodes } = model;
  // By route processes (the warehouse entry is one more node, not a process of the route).
  const mode = labelMode(nodes.filter((n) => n.type !== "ENTRY").length);
  const scroller = useRef<HTMLDivElement>(null);
  const focusKey = model.focusKey;
  // Long routes: bring the current step into view inside the strip (never the page).
  useEffect(() => {
    const box = scroller.current;
    if (!box || box.scrollWidth <= box.clientWidth || !focusKey) return;
    const el = box.querySelector<HTMLElement>(`[data-node="${focusKey}"]`);
    if (el) box.scrollLeft = el.offsetLeft - box.clientWidth / 2 + el.offsetWidth / 2;
  }, [focusKey]);

  return (
    <div className="flex flex-col gap-2">
      <p className="text-xs text-ink-3 sm:hidden">
        Avance por pasos: {model.progress.done} de {model.progress.total} procesos completados ·{" "}
        {model.progress.percent} %
      </p>
      <div ref={scroller} className="overflow-x-auto pb-1">
        <ol
          className="grid pt-1"
          style={{
            gridTemplateColumns: `repeat(${nodes.length}, minmax(${MIN_WIDTH[mode]}px, 1fr))`,
          }}
          aria-label="Secuencia de la ruta congelada"
        >
          {nodes.map((n, i) => {
            const nextNode = nodes[i + 1];
            const lineDone =
              n.status === "COMPLETED" &&
              (nextNode?.status === "COMPLETED" || nextNode?.status === "IN_PROCESS");
            const isFocus = n.key === focusKey;
            return (
              <li key={n.key} data-node={n.key} className="relative flex flex-col items-center">
                {nextNode && (
                  <span
                    aria-hidden
                    className={cx(
                      "absolute top-[17px] left-1/2 h-0.5 w-full",
                      lineDone ? "bg-ok" : "bg-line-strong",
                    )}
                  />
                )}
                <NodeButton
                  node={n}
                  selected={n.key === selectedKey}
                  hold={isFocus && context.quality === "HOLD"}
                  onSelect={onSelect}
                />
                <NodeLabel node={n} mode={mode} />
              </li>
            );
          })}
        </ol>
      </div>
      <Legend />
    </div>
  );
}

function NodeButton({
  node: n,
  selected,
  hold,
  onSelect,
}: {
  node: RouteNode;
  selected: boolean;
  hold: boolean;
  onSelect: (k: string) => void;
}) {
  const current = n.status === "IN_PROCESS";
  const TypeIcon = n.type === "ENTRY" ? Warehouse : n.type === "SHIP" ? Truck : null;
  const content =
    n.status === "COMPLETED" ? (
      <Check size={17} strokeWidth={3} aria-hidden />
    ) : n.status === "SKIPPED" ? (
      <Minus size={16} strokeWidth={3} aria-hidden />
    ) : TypeIcon ? (
      <TypeIcon size={16} aria-hidden />
    ) : (
      <span className="tabular text-[13px] font-semibold">{n.position}</span>
    );
  return (
    <button
      type="button"
      onClick={() => onSelect(n.key)}
      aria-pressed={selected}
      aria-label={nodeTitle(n)}
      title={nodeTitle(n)}
      className={cx(
        "relative z-[1] flex size-9 shrink-0 items-center justify-center rounded-full transition-colors duration-150 motion-reduce:transition-none",
        n.status === "COMPLETED" && "bg-ok text-white hover:bg-ok/90",
        current && "bg-brand text-brand-ink ring-4 ring-brand/20 hover:bg-brand-dark",
        n.status === "PENDING" && "border-2 border-line-strong bg-panel text-ink-3 hover:bg-hover",
        n.status === "SKIPPED" &&
          "border-2 border-dashed border-silver bg-surface-2 text-ink-3 hover:bg-hover",
        selected && "outline-2 outline-offset-2 outline-accent",
      )}
    >
      {content}
      {n.rework && (
        <span className="absolute -top-1.5 -right-1.5 flex size-4 items-center justify-center rounded-full border border-warn/40 bg-warn-bg text-warn">
          <RotateCcw size={10} strokeWidth={2.75} aria-hidden />
        </span>
      )}
      {hold && (
        <span className="absolute -bottom-1.5 -right-1.5 flex size-4 items-center justify-center rounded-full border border-hold/40 bg-hold-bg text-hold">
          <OctagonMinus size={10} strokeWidth={2.75} aria-hidden />
        </span>
      )}
    </button>
  );
}

function NodeLabel({ node: n, mode }: { node: RouteNode; mode: "name" | "code" | "number" }) {
  const current = n.status === "IN_PROCESS";
  const tone = current ? "text-brand font-semibold" : n.rework ? "text-warn" : "text-ink-2";
  if (mode === "number")
    return (
      <span className={cx("tabular mt-1 text-[11px]", tone)}>
        {n.type === "ENTRY" ? "ALM" : n.type === "SHIP" ? "SHIP" : n.position}
      </span>
    );
  if (mode === "code")
    return (
      <span className={cx("mt-1 px-0.5 text-center font-mono text-[11px] break-all", tone)}>
        {n.type === "ENTRY" ? "Almacén" : n.code}
      </span>
    );
  return (
    <span className="mt-1 flex max-w-full flex-col items-center px-1 text-center">
      <span className={cx("font-mono text-[11px]", current ? "text-brand" : "text-ink-3")}>
        {n.type === "ENTRY" ? "Almacén" : n.code}
      </span>
      <span className={cx("line-clamp-2 text-xs leading-tight", tone)}>{n.name}</span>
    </span>
  );
}

function Legend() {
  const dot = "inline-flex size-3.5 items-center justify-center rounded-full";
  return (
    <ul className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-ink-3" aria-label="Simbología">
      <li className="inline-flex items-center gap-1">
        <span className={cx(dot, "bg-ok text-white")}>
          <Check size={9} strokeWidth={3.5} aria-hidden />
        </span>
        Completado
      </li>
      <li className="inline-flex items-center gap-1">
        <span className={cx(dot, "bg-brand")} />
        Actual
      </li>
      <li className="inline-flex items-center gap-1">
        <span className={cx(dot, "border-2 border-line-strong bg-panel")} />
        Pendiente
      </li>
      <li className="inline-flex items-center gap-1">
        <span className={cx(dot, "border-2 border-dashed border-silver bg-surface-2")} />
        Omitido
      </li>
      <li className="inline-flex items-center gap-1">
        <span className={cx(dot, "border border-warn/40 bg-warn-bg text-warn")}>
          <RotateCcw size={8} strokeWidth={3} aria-hidden />
        </span>
        Retrabajo
      </li>
      <li className="inline-flex items-center gap-1">
        <span className={cx(dot, "border border-line-strong bg-panel outline-2 outline-accent")} />
        Seleccionado
      </li>
    </ul>
  );
}

/* ───────────── previous / current / next ───────────── */

function FocusCards({
  model,
  context,
  selectedKey,
  onSelect,
}: {
  model: RouteModel;
  context: RouteContext;
  selectedKey: string | null;
  onSelect: (k: string) => void;
}) {
  const { prev, next } = neighbours(model);
  const focusNode = model.nodes.find((n) => n.key === model.focusKey) ?? null;

  const tags: { tone: "hold" | "warn" | "done"; icon: LucideIcon; text: string }[] = [];
  if (context.quality === "HOLD")
    tags.push({
      tone: "hold",
      icon: OctagonMinus,
      text: `En HOLD${context.holdReasons.length ? `: ${context.holdReasons.join(", ")}` : ""}`,
    });
  if (context.quality === "REWORK" || (focusNode?.rework && focusNode.status === "IN_PROCESS"))
    tags.push({ tone: "warn", icon: RotateCcw, text: "En retrabajo" });

  const caption: Record<RouteModel["focus"], string> = {
    PROCESS:
      context.workflow === "WAITING"
        ? "Proceso actual · validado, esperando movimiento"
        : "Proceso actual",
    WAREHOUSE_ENTRY: "Ruta terminada: por entrar a almacén",
    IN_WAREHOUSE: `En almacén${context.place ? ` · ${context.place}` : ""}`,
    SHIPPED: "Embarcada",
    NONE:
      context.workflow === "DEPLETED"
        ? "Vacía (0 piezas): sin proceso actual"
        : context.workflow === "CLOSED"
          ? "Cerrada: sin proceso actual"
          : "Sin proceso actual",
  };

  return (
    <div className="grid gap-2 sm:grid-cols-3">
      <StepCard
        heading="Proceso anterior"
        node={prev}
        empty={model.focus === "NONE" ? "Sin pasos completados" : "Es el primer proceso de la ruta"}
        selected={!!prev && prev.key === selectedKey}
        onSelect={onSelect}
      />
      <StepCard
        heading={caption[model.focus]}
        node={focusNode}
        empty={caption[model.focus]}
        selected={!!focusNode && focusNode.key === selectedKey}
        onSelect={onSelect}
        current
        tags={tags}
      />
      <StepCard
        heading="Siguiente"
        node={next}
        empty={
          model.focus === "SHIPPED"
            ? "Ruta terminada: carga embarcada"
            : model.focus === "NONE"
              ? "Sin pasos por hacer"
              : "Es el último paso de la ruta"
        }
        selected={!!next && next.key === selectedKey}
        onSelect={onSelect}
      />
    </div>
  );
}

function StepCard({
  heading,
  node,
  empty,
  selected,
  onSelect,
  current,
  tags = [],
}: {
  heading: string;
  node: RouteNode | null;
  empty: string;
  selected: boolean;
  onSelect: (k: string) => void;
  current?: boolean;
  tags?: { tone: "hold" | "warn" | "done"; icon: LucideIcon; text: string }[];
}) {
  const box = cx(
    "flex min-w-0 flex-col gap-0.5 rounded-control border px-3 py-2 text-left",
    current ? "border-accent/40 bg-selected" : "border-line bg-panel",
    selected && "outline-2 outline-offset-1 outline-accent",
  );
  const tagList = tags.length > 0 && (
    <span className="mt-1 flex flex-wrap gap-1">
      {tags.map((t) => (
        <span
          key={t.text}
          className={cx(
            "inline-flex items-center gap-1 rounded-badge px-1.5 py-0.5 text-[11px] font-semibold",
            t.tone === "hold" ? "bg-hold-bg text-hold" : "bg-warn-bg text-warn",
          )}
        >
          <t.icon size={12} aria-hidden />
          {t.text}
        </span>
      ))}
    </span>
  );
  if (!node)
    return (
      <div className={cx(box, !current && "border-dashed bg-canvas")}>
        <span className="text-xs font-medium text-ink-3">{current ? "Situación" : heading}</span>
        <span className="text-sm font-semibold text-ink-2">{empty}</span>
        {tagList}
      </div>
    );
  return (
    <button
      type="button"
      onClick={() => onSelect(node.key)}
      aria-pressed={selected}
      className={cx(box, "transition-colors duration-150 hover:border-accent/60")}
    >
      <span className={cx("text-xs font-medium", current ? "text-brand" : "text-ink-3")}>
        {heading}
      </span>
      <span className="flex min-w-0 items-baseline gap-2">
        <span className="font-mono text-[12.5px] text-ink-2">
          {node.type === "ENTRY" ? "Almacén" : node.code}
        </span>
        {node.rework && <span className="text-[11px] font-semibold text-warn">RETRABAJO</span>}
      </span>
      <span className="truncate text-sm font-semibold text-ink" title={node.name}>
        {node.name}
      </span>
      <StatusText node={node} className="text-xs" />
      {tagList}
    </button>
  );
}

/* ───────────── detail table ───────────── */

function RouteTable({
  model,
  selectedKey,
  onSelect,
}: {
  model: RouteModel;
  selectedKey: string | null;
  onSelect: (k: string) => void;
}) {
  return (
    <div className="max-h-[26rem] overflow-auto rounded-control border border-line">
      <table className={table.table}>
        <thead className={table.thead}>
          <tr>
            <th className={table.thNum}>#</th>
            <th className={table.th}>Proceso</th>
            <th className={table.th}>Estado</th>
            <th className={table.th}>Llegada</th>
            <th className={table.th}>Fin</th>
            <th className={table.th}>Tiempo / objetivo</th>
            <th className={table.th}>Cycle Counter</th>
            <th className={table.th}>Ubicación confirmada</th>
          </tr>
        </thead>
        <tbody>
          {model.nodes.map((n) => {
            const selected = n.key === selectedKey;
            return (
              <tr
                key={n.key}
                onClick={() => onSelect(n.key)}
                aria-selected={selected}
                className={cx(
                  "cursor-pointer border-b border-line last:border-b-0",
                  selected
                    ? "bg-selected"
                    : n.status === "IN_PROCESS"
                      ? "bg-hover"
                      : "hover:bg-hover",
                )}
              >
                <td
                  className={cx(
                    table.tdNum,
                    "border-l-[3px] py-1",
                    n.status === "IN_PROCESS"
                      ? "border-l-brand"
                      : selected
                        ? "border-l-accent"
                        : "border-l-transparent",
                  )}
                >
                  {n.position ?? "—"}
                </td>
                <td className={cx(table.td, "py-1")}>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onSelect(n.key);
                    }}
                    className="text-left"
                    aria-pressed={selected}
                  >
                    {n.type !== "ENTRY" && (
                      <span className={cx(table.mono, "mr-1.5 text-ink-2")}>{n.code}</span>
                    )}
                    <span className="font-semibold">{n.name}</span>
                    {n.rework && (
                      <span className="ml-1.5 text-[11px] font-semibold text-warn">RETRABAJO</span>
                    )}
                    {n.type === "ENTRY" && (
                      <span className="block text-xs text-ink-3">
                        Almacén confirma que llegó (FG)
                      </span>
                    )}
                    {n.type === "SHIP" && (
                      <span className="block text-xs text-ink-3">
                        Se cumple al escanear la caja en el andén
                      </span>
                    )}
                  </button>
                </td>
                <td className={cx(table.td, "py-1 whitespace-nowrap")}>
                  <StatusText node={n} className="text-[13px]" />
                </td>
                <td className={cx(table.td, "py-1 whitespace-nowrap text-ink-2")}>
                  {n.arrivedAt ? formatDateTime(n.arrivedAt) : "—"}
                </td>
                <td className={cx(table.td, "py-1 whitespace-nowrap text-ink-2")}>
                  {n.completedAt ? formatDateTime(n.completedAt) : "—"}
                </td>
                <td
                  className={cx(
                    table.td,
                    "py-1 whitespace-nowrap",
                    n.overTarget && "font-semibold text-hold",
                  )}
                >
                  {n.elapsedMinutes !== null ? formatMinutes(n.elapsedMinutes) : "—"}
                  {n.targetMinutes ? ` / ${formatMinutes(n.targetMinutes)}` : ""}
                  {n.overTarget && " ▲"}
                </td>
                <td className={cx(table.td, "py-1")}>
                  {n.type === "PROCESS" ? (
                    n.cycle ? (
                      <span className="text-[13px]">
                        <span className="whitespace-nowrap">
                          <span className="text-ok">✓</span> {n.cycle.by}
                        </span>
                        <span className="block text-xs text-ink-3">
                          {formatQty(n.cycle.quantity)} pzs
                        </span>
                        <span className="block text-xs text-ink-3">
                          {formatDateTime(n.cycle.at)}
                        </span>
                      </span>
                    ) : (
                      <SealState state={cycleState(n)} />
                    )
                  ) : n.confirmation ? (
                    <span className="text-[13px]">
                      <span className="text-ok">✓</span> {n.confirmation.by}
                      <span className="block text-xs text-ink-3">
                        {n.confirmation.detail} · {formatDateTime(n.confirmation.at)}
                      </span>
                    </span>
                  ) : (
                    <SealState
                      state={
                        n.status === "COMPLETED"
                          ? "unavailable"
                          : n.status === "IN_PROCESS"
                            ? "pending"
                            : "na"
                      }
                    />
                  )}
                </td>
                <td className={cx(table.td, "py-1")}>
                  {n.location ? (
                    <span className="text-[13px]">
                      <span className="whitespace-nowrap">
                        <span className="text-ok">✓</span> {n.location.by ?? n.location.source}
                      </span>
                      <span className="block text-xs text-ink-3">
                        {formatDateTime(n.location.at)}
                      </span>
                    </span>
                  ) : (
                    <SealState state={locationState(n)} />
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/* ───────────── detail of the selected step ───────────── */

type SealStateKind = "done" | "pending" | "not-required" | "unavailable" | "na";

const SEAL_STATE: Record<SealStateKind, { text: string; cls: string }> = {
  done: { text: "Registrada", cls: "bg-ok-bg text-ok" },
  pending: { text: "Pendiente", cls: "bg-wait-bg text-wait" },
  "not-required": { text: "No requerida", cls: "bg-done-bg text-done" },
  unavailable: { text: "No disponible", cls: "border border-dashed border-line-strong text-ink-3" },
  na: { text: "—", cls: "text-ink-3" },
};

function SealState({ state }: { state: SealStateKind }) {
  const s = SEAL_STATE[state];
  if (state === "na") return <span className="text-ink-3">—</span>;
  return (
    <span
      className={cx(
        "inline-flex items-center rounded-badge px-1.5 py-0.5 text-[11px] font-semibold",
        s.cls,
      )}
    >
      {s.text}
    </span>
  );
}

function cycleState(n: RouteNode): SealStateKind {
  if (n.type !== "PROCESS") return "not-required";
  if (n.cycle) return "done";
  if (n.status === "SKIPPED") return "not-required";
  if (n.status === "COMPLETED") return "unavailable";
  return "pending";
}

function locationState(n: RouteNode): SealStateKind {
  if (n.type !== "PROCESS") return "not-required";
  if (n.location) return "done";
  if (n.status === "SKIPPED") return "not-required";
  if (n.status === "COMPLETED") return "unavailable";
  return "pending";
}

function NodeDetail({ node: n, focus }: { node: RouteNode; focus: boolean }) {
  const elapsed =
    n.elapsedMinutes !== null
      ? `${formatMinutes(n.elapsedMinutes)}${n.elapsedRunning ? " (en curso)" : ""}`
      : null;
  return (
    <section
      aria-label={`Detalle de ${n.name}`}
      className="rounded-control border border-line bg-canvas p-3"
    >
      <header className="mb-2 flex flex-wrap items-center gap-x-3 gap-y-1">
        <h3 className="text-sm font-semibold text-ink">
          {n.position !== null ? `Paso ${n.position} · ` : ""}
          {n.type === "ENTRY" ? "" : <span className="font-mono">{n.code} </span>}
          {n.name}
        </h3>
        <StatusText node={n} className="text-xs" />
        {n.rework && (
          <span className="inline-flex items-center gap-1 rounded-badge bg-warn-bg px-1.5 py-0.5 text-[11px] font-semibold text-warn">
            <RotateCcw size={11} aria-hidden /> Retrabajo
          </span>
        )}
        {focus && <span className="text-xs text-ink-3">· donde está la carga</span>}
      </header>
      <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-[13px] sm:grid-cols-3 2xl:grid-cols-5">
        {n.type !== "ENTRY" && (
          <>
            <Item label="Posición en la ruta congelada" value={String(n.position)} />
            <Item label="Código" value={n.code} mono />
          </>
        )}
        <Item label="Llegada" value={n.arrivedAt ? formatDateTime(n.arrivedAt) : null} />
        <Item label="Fin" value={n.completedAt ? formatDateTime(n.completedAt) : null} />
        <Item
          label="Tiempo transcurrido"
          value={elapsed}
          tone={n.overTarget ? "text-hold font-semibold" : undefined}
        />
        <Item
          label="Objetivo"
          value={n.targetMinutes ? formatMinutes(n.targetMinutes) : null}
          missing={n.type === "PROCESS" ? "Sin objetivo" : "No aplica"}
        />
        {n.type === "PROCESS" && (
          <>
            <Item
              label="Cantidad validada"
              value={n.cycle ? `${formatQty(n.cycle.quantity)} pzs` : null}
              state={n.cycle ? undefined : cycleState(n)}
            />
            <Item
              label="Sello Cycle Counter"
              value={n.cycle ? `${n.cycle.by ?? "—"} · ${formatDateTime(n.cycle.at)}` : null}
              state={cycleState(n)}
            />
            <Item
              label="Ubicación confirmada"
              value={
                n.location
                  ? `${n.location.by ?? n.location.source} · ${formatDateTime(n.location.at)}`
                  : null
              }
              hint={n.location && n.location.by ? n.location.source : undefined}
              state={locationState(n)}
            />
            {n.quality && (
              <Item
                label="Sello Calidad (histórico)"
                value={`${n.quality.by ?? "—"} · ${formatDateTime(n.quality.at)}`}
                state="done"
              />
            )}
          </>
        )}
        {n.type !== "PROCESS" && (
          <Item
            label={n.type === "ENTRY" ? "Confirmación de Almacén" : "Escaneo en el andén"}
            value={
              n.confirmation ? `${n.confirmation.by} · ${formatDateTime(n.confirmation.at)}` : null
            }
            hint={n.confirmation?.detail}
            state={n.confirmation ? "done" : n.status === "COMPLETED" ? "unavailable" : "pending"}
          />
        )}
      </dl>
    </section>
  );
}

function Item({
  label,
  value,
  state,
  hint,
  mono,
  tone,
  missing = "—",
}: {
  label: string;
  value: string | null;
  state?: SealStateKind;
  hint?: string;
  mono?: boolean;
  tone?: string;
  missing?: string;
}) {
  return (
    <div className="min-w-0">
      <dt className="flex items-center gap-1.5 text-xs text-ink-3">
        {label}
        {state && state !== "na" && <SealState state={state} />}
      </dt>
      <dd className={cx("break-words text-ink", mono && "font-mono text-[12.5px]", tone)}>
        {value ?? <span className="text-ink-3">{state ? "" : missing}</span>}
        {hint && <span className="block text-xs text-ink-3">{hint}</span>}
      </dd>
    </div>
  );
}
