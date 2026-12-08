import type { Metadata } from "next";
import {
  Ban,
  Circle,
  CircleCheck,
  CircleMinus,
  CirclePlay,
  OctagonMinus,
  type LucideIcon,
} from "lucide-react";
import Link from "next/link";
import { getLoadView } from "@/application/queries/load-view";
import { requirePermission } from "@/app/lib/session";
import { parseScannedCode } from "@/domain/ids";
import { prisma } from "@/infrastructure/db/prisma";
import { AppHeader } from "@/ui/app-header";
import { formatDateTime, formatQty } from "@/ui/format";
import { requirementText } from "@/ui/requirement-text";
import { StatusBadge } from "@/ui/status-badge";
import { ScanToLoad } from "../../scan-to-load";
import { activeReasons } from "@/application/queries/config";
import { LoadActions } from "@/ui/load-actions";

export async function generateMetadata({
  params,
}: PageProps<"/piso/carga/[code]">): Promise<Metadata> {
  const { code } = await params;
  return { title: parseScannedCode(code) ?? "Carga" };
}

/** Done, current, pending: told apart by icon + text weight + color, never color alone. */
const STEP_STATUS: Record<string, { icon: LucideIcon; cls: string; label: string }> = {
  COMPLETED: { icon: CircleCheck, cls: "text-ok", label: "Completado" },
  IN_PROCESS: { icon: CirclePlay, cls: "text-wait font-semibold", label: "Actual" },
  PENDING: { icon: Circle, cls: "text-ink-3", label: "Pendiente" },
  SKIPPED: { icon: CircleMinus, cls: "text-ink-3 line-through", label: "Omitido" },
};

export default async function FloorLoadPage({ params }: PageProps<"/piso/carga/[code]">) {
  const user = await requirePermission("load.view");
  const { code } = await params;
  const view = await getLoadView(prisma, decodeURIComponent(code), user);

  if (!view) {
    return (
      <>
        <AppHeader user={user} />
        <main className="mx-auto flex w-full max-w-xl flex-col gap-4 p-4">
          <p
            role="alert"
            className="rounded-control border border-hold/30 bg-hold-bg p-4 text-lg font-semibold text-hold"
          >
            No existe la carga “{decodeURIComponent(code)}”. Revisa el ticket y escanea de nuevo.
          </p>
          <ScanToLoad label="Escanear otra carga" />
        </main>
      </>
    );
  }

  return (
    <>
      <AppHeader user={user} />
      <main className="mx-auto flex w-full max-w-xl flex-1 flex-col gap-3 p-3">
        {/* Critical information first, large */}
        <section className="rounded-card border border-line bg-panel p-3 shadow-card">
          <div className="flex items-start justify-between gap-2">
            <h1 className="font-mono text-2xl font-semibold break-words">{view.displayCode}</h1>
            <StatusBadge status={view.status} size="lg" />
          </div>
          <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-lg">
            <dt className="text-ink-3">PN</dt>
            <dd className="font-semibold">{view.partNumber}</dd>
            <dt className="text-ink-3">SO</dt>
            <dd className="font-semibold">{view.shopOrderNumber}</dd>
            <dt className="text-ink-3">Proceso</dt>
            <dd className="font-semibold">
              {view.currentStep?.label ?? locationLabel(view.inventoryState)}
            </dd>
          </dl>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="text-5xl font-semibold">{formatQty(view.quantity)}</span>
            <span className="text-lg text-ink-2">piezas</span>
          </div>
        </section>

        {view.openHolds.map((h) => (
          <section
            key={h.id}
            className="rounded-control border border-hold/30 bg-hold-bg p-3 text-hold"
          >
            <p className="flex items-center gap-2 text-lg font-semibold">
              <OctagonMinus size={18} aria-hidden className="inline align-[-0.15em]" /> HOLD:{" "}
              {h.reason}
            </p>
            {h.comment && <p className="font-semibold">{h.comment}</p>}
            <p className="text-sm">
              {h.location} · {h.by} · {formatDateTime(h.at)}
            </p>
          </section>
        ))}

        {view.pendingDiscrepancy && (
          <section className="rounded-control border border-hold/30 bg-hold-bg p-3 text-hold">
            <p className="text-lg font-semibold">
              <Ban size={18} aria-hidden className="mr-1 inline align-[-0.15em]" />
              BLOQUEADA: aumento pendiente {view.pendingDiscrepancy.previousQty} →{" "}
              {view.pendingDiscrepancy.proposedQty}
            </p>
            <p className="font-semibold">Motivo: {view.pendingDiscrepancy.reason}</p>
            <p className="text-sm">
              Solicitado por {view.pendingDiscrepancy.by} ·{" "}
              {formatDateTime(view.pendingDiscrepancy.at)} · Espera aprobación de Admin
            </p>
          </section>
        )}

        <p className="rounded-r-control border-l-[3px] border-l-edge-info bg-wait-bg p-3 font-semibold text-wait">
          {requirementText(view.requirement)}
        </p>

        <LoadActions view={view} reasons={await activeReasons(prisma)} />

        {view.canPrintTicket && (
          <Link
            href={`/tickets/${view.code}`}
            className="flex h-14 items-center justify-center rounded-control border border-line-strong bg-panel text-lg font-semibold text-brand"
          >
            {view.printCount > 0 ? "REIMPRIMIR TICKET" : "IMPRIMIR TICKET"}
          </Link>
        )}

        <details className="rounded-control border border-line bg-panel p-3">
          <summary className="cursor-pointer font-semibold text-ink">
            Ruta ({view.steps.length} procesos)
          </summary>
          <ol className="mt-2 flex flex-col gap-1">
            {view.steps.map((s) => {
              const st = STEP_STATUS[s.status];
              return (
                <li key={s.position} className={`flex flex-wrap items-baseline gap-x-2 ${st.cls}`}>
                  <span role="img" aria-label={st.label} className="self-center">
                    <st.icon size={15} aria-hidden />
                  </span>
                  <span>{s.label}</span>
                  {s.kind === "REWORK" && (
                    <span className="text-xs font-semibold text-warn">RETRABAJO</span>
                  )}
                  <span className="text-xs text-ink-3">
                    {s.cycle
                      ? `CC: ${s.cycle.by} (${s.cycle.quantity})`
                      : s.status === "PENDING"
                        ? ""
                        : "CC pendiente"}
                    {s.requiresQualitySeal &&
                      (s.quality ? ` · Calidad: ${s.quality.by}` : " · Calidad pendiente")}
                  </span>
                </li>
              );
            })}
          </ol>
        </details>

        <Link
          href="/piso"
          className="flex h-14 items-center justify-center rounded-control border border-line-strong bg-panel text-lg font-semibold text-brand"
        >
          Escanear siguiente carga
        </Link>
      </main>
    </>
  );
}

function locationLabel(inv: string): string {
  return (
    {
      PRE_WAREHOUSE: "Pre-almacén",
      WAREHOUSE: "Almacén",
      OUT: "Fuera de planta",
      PRODUCTION: "Producción",
    }[inv] ?? inv
  );
}
