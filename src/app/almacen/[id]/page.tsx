import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { warehouseBoxHistory, type MovementView } from "@/application/warehouse";
import { requirePermission } from "@/app/lib/session";
import { can } from "@/domain/permissions";
import { DEFAULT_SHIFT_SCHEDULE, plantDateOf } from "@/domain/shifts";
import type { BoxData } from "@/domain/warehouse/box";
import { prisma } from "@/infrastructure/db/prisma";
import { AppHeader } from "@/ui/app-header";
import { formatDateTime, formatQty } from "@/ui/format";
import { Badge, Banner, PageHeader, Panel, btnSecondary, cx, table } from "@/ui/kit";
import { BoxForm } from "../box-form";
import { warehouseEnabled } from "../enabled";
import { RemoveBox } from "../remove-box";

export const metadata: Metadata = { title: "Caja · Almacén" };

const TYPE_LABELS: Record<MovementView["type"], string> = {
  IMPORT: "Importada de ARGOS",
  CREATE: "Capturada",
  EDIT: "Editada",
  MOVE: "Reubicada",
  REMOVE: "Dada de baja",
};

const FIELD_LABELS: [keyof BoxData, string][] = [
  ["kind", "Tipo"],
  ["partNumber", "Número de parte"],
  ["wipStepSeq", "Paso WIP (sec.)"],
  ["wipStepCode", "Paso WIP (proceso)"],
  ["rack", "Rack / área"],
  ["side", "Lado"],
  ["position", "Posición"],
  ["pieces", "Piezas"],
  ["addedOn", "Fecha añadida"],
  ["shopOrder", "Shop order"],
  ["shopOrderDate", "Fecha shop order"],
];

const show = (v: unknown) => (v === null || v === undefined || v === "" ? "—" : String(v));
const place = (b: Pick<BoxData, "rack" | "side" | "position">) =>
  b.rack === b.side ? b.rack : `${b.side}${b.position ?? "?"} (${b.rack})`;

function changes(m: MovementView): string {
  if (m.type === "REMOVE") return `Motivo: ${m.reason ?? "—"}`;
  if (!m.before || !m.after) return m.after ? `En ${place(m.after)}` : "";
  return FIELD_LABELS.filter(([k]) => show(m.before![k]) !== show(m.after![k]))
    .map(([k, label]) => `${label}: ${show(m.before![k])} → ${show(m.after![k])}`)
    .join(" · ");
}

export default async function WarehouseBoxPage({ params }: PageProps<"/almacen/[id]">) {
  if (!warehouseEnabled()) notFound();
  const user = await requirePermission("warehouse.boxes.view");
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const h = await warehouseBoxHistory(prisma, id);
  if (!h) notFound();
  const { box, movements } = h;
  const removed = box.removedAt !== null;
  const canManage = can(user.role, "warehouse.boxes.manage") && !removed;
  const today = plantDateOf(new Date(), DEFAULT_SHIFT_SCHEDULE.timeZone);

  return (
    <>
      <AppHeader user={user} />
      <main className="flex w-full flex-1 flex-col gap-3 p-3 sm:px-4 xl:px-5">
        <PageHeader
          title={
            <span className="flex flex-wrap items-center gap-2">
              Caja {box.kind} · {place(box)}
              <Badge tone={box.kind === "FG" ? "success" : "info"}>{box.kind}</Badge>
            </span>
          }
          subtitle={
            box.legacyArgosId !== null
              ? `Importada de ARGOS (id ${box.legacyArgosId}) · alta ${formatDateTime(box.createdAt)}`
              : `Alta ${formatDateTime(box.createdAt)}`
          }
          right={
            <Link href="/almacen" className={btnSecondary}>
              ← Almacén
            </Link>
          }
        />

        {removed && (
          <Banner tone="neutral">
            Dada de baja el {formatDateTime(box.removedAt!)}. Motivo: {box.removedReason}.
          </Banner>
        )}
        {!removed && box.missingFields.length > 0 && (
          <Banner tone="warning" role="status">
            Incompleta. Falta: {box.missingFields.join(", ")}.
          </Banner>
        )}
        {!removed && box.misplaced && (
          <Banner tone="warning" role="status">
            {box.misplaced}.
          </Banner>
        )}

        {canManage ? (
          <Panel title="Editar o reubicar" subtitle="Cambiar rack, lado o posición queda como reubicación en el historial.">
            <BoxForm
              mode="edit"
              boxId={box.id}
              version={box.version}
              today={today}
              initial={{
                kind: box.kind,
                partNumber: box.partNumber ?? "",
                wipStep: box.wipStepSeq !== null ? String(box.wipStepSeq) : (box.wipStepCode ?? ""),
                rack: box.rack,
                side: box.side,
                position: box.position === null ? "" : String(box.position),
                pieces: box.pieces === null ? "" : String(box.pieces),
                addedOn: box.addedOn ?? "",
                shopOrder: box.shopOrder ?? "",
                shopOrderDate: box.shopOrderDate ?? "",
              }}
            />
            <div className="mt-4 border-t border-line pt-3">
              <RemoveBox id={box.id} version={box.version} />
            </div>
          </Panel>
        ) : (
          <Panel title="Datos">
            <dl className="grid grid-cols-2 gap-x-6 gap-y-1 text-sm sm:grid-cols-4">
              {FIELD_LABELS.map(([k, label]) => (
                <div key={k}>
                  <dt className="text-xs text-ink-3">{label}</dt>
                  <dd className="font-medium">
                    {k === "pieces" && box.pieces !== null ? formatQty(box.pieces) : show(box[k])}
                  </dd>
                </div>
              ))}
            </dl>
          </Panel>
        )}

        <Panel title={`Historial (${movements.length})`} bodyClassName="px-0 pb-1">
          <div className={table.wrap}>
            <table className={table.table}>
              <thead className={table.thead}>
                <tr>
                  <th className={table.th}>Cuándo</th>
                  <th className={table.th}>Qué</th>
                  <th className={table.th}>Quién</th>
                  <th className={table.th}>Cambios</th>
                </tr>
              </thead>
              <tbody>
                {movements.map((m) => (
                  <tr key={m.id} className={table.tr}>
                    <td className={cx(table.td, "whitespace-nowrap")}>{formatDateTime(m.occurredAt)}</td>
                    <td className={cx(table.td, "font-semibold")}>{TYPE_LABELS[m.type]}</td>
                    <td className={table.td}>{m.actor ?? (m.type === "IMPORT" ? "ARGOS" : "—")}</td>
                    <td className={cx(table.td, "text-xs")}>
                      {changes(m)}
                      {m.type === "IMPORT" && m.reason && (
                        <span className="block text-ink-3">{m.reason}</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>
      </main>
    </>
  );
}
