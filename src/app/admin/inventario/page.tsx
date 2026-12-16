import type { Metadata } from "next";
import Link from "next/link";
import { getInventory } from "@/application/queries/admin";
import { prisma } from "@/infrastructure/db/prisma";
import { Download, Filter, X } from "lucide-react";
import { formatQty } from "@/ui/format";
import { btnPrimary, btnSecondary, inputClass, labelClass, table as t } from "@/ui/kit";
import { LoadTable } from "@/ui/load-table";
import { Section } from "@/ui/section";

export const metadata: Metadata = { title: "Inventario" };

const STAGES = [
  ["", "Todas las etapas"],
  ["PRODUCTION", "Producción"],
  ["PRE_WAREHOUSE", "Por entrar a almacén"],
  ["WAREHOUSE", "Almacén"],
] as const;

export default async function InventoryPage({ searchParams }: PageProps<"/admin/inventario">) {
  const sp = await searchParams;
  const str = (v: unknown) => (typeof v === "string" && v ? v : undefined);
  const filter = {
    stage: str(sp.etapa),
    partNumber: str(sp.pn),
    process: str(sp.proceso),
    includeClosed: sp.cerradas === "1",
  };
  const inv = await getInventory(prisma, filter);
  const select = inputClass;
  return (
    <>
      <form className="flex flex-wrap items-end gap-x-3 gap-y-2 rounded-card border border-line bg-panel px-3 py-2.5 shadow-card">
        <label className={labelClass}>
          Etapa
          <select name="etapa" defaultValue={filter.stage ?? ""} className={select}>
            {STAGES.map(([v, l]) => (
              <option key={v} value={v}>
                {l}
              </option>
            ))}
          </select>
        </label>
        <label className={labelClass}>
          Número de parte
          <select name="pn" defaultValue={filter.partNumber ?? ""} className={select}>
            <option value="">Todos</option>
            {inv.options.partNumbers.map((p) => (
              <option key={p}>{p}</option>
            ))}
          </select>
        </label>
        <label className={labelClass}>
          Proceso actual
          <select name="proceso" defaultValue={filter.process ?? ""} className={select}>
            <option value="">Todos</option>
            {inv.options.processes.map((p) => (
              <option key={p.code} value={p.code}>
                {p.code} {p.name}
              </option>
            ))}
          </select>
        </label>
        <label className="flex h-9 items-center gap-1.5 text-sm text-ink-2">
          <input type="checkbox" name="cerradas" value="1" defaultChecked={filter.includeClosed} />
          Incluir vacías/cerradas
        </label>
        <button className={btnPrimary}>
          <Filter size={15} aria-hidden />
          Filtrar
        </button>
        <Link href="/admin/inventario" className={btnSecondary}>
          <X size={15} aria-hidden />
          Limpiar
        </Link>
        <a
          // Same filters as the screen (from the URL); a file download, not a navigation.
          href={`/api/export/inventario?${new URLSearchParams(
            Object.entries({
              etapa: filter.stage,
              pn: filter.partNumber,
              proceso: filter.process,
              cerradas: filter.includeClosed ? "1" : undefined,
            }).filter((e): e is [string, string] => !!e[1]),
          )}`}
          className={btnSecondary}
        >
          <Download size={15} aria-hidden />
          Descargar Excel
        </a>
        <div className="ml-auto text-right">
          <div className="text-xs font-medium text-ink-3">Total</div>
          <div className="tabular text-2xl leading-tight font-semibold text-ink">
            {formatQty(inv.totals.pieces)} pzs · {inv.totals.loads} cargas
          </div>
        </div>
      </form>
      <div className="grid items-start gap-3 lg:grid-cols-2">
        <Section title="Por número de parte">
          <Totals rows={inv.byPartNumber} />
        </Section>
        <Section title="Por ubicación / proceso">
          <Totals rows={inv.byLocation} />
        </Section>
      </div>
      <Section title="Cargas" count={inv.rows.length}>
        {inv.truncated && (
          <p className="px-3 py-2 text-sm font-semibold text-warn">
            Se muestran las primeras 1000. Filtra para acotar.
          </p>
        )}
        <LoadTable rows={inv.rows} />
      </Section>
    </>
  );
}

function Totals({ rows }: { rows: { key: string; loads: number; pieces: number }[] }) {
  if (rows.length === 0) return <p className="px-3 py-2 text-sm text-ink-3">Sin datos.</p>;
  return (
    <table className={t.table}>
      <tbody>
        {rows.map((r) => (
          <tr key={r.key} className={t.tr}>
            <td className={t.td}>{r.key}</td>
            <td className={`${t.tdNum} text-ink-3`}>{r.loads} cargas</td>
            <td className={`${t.tdNum} font-semibold`}>{formatQty(r.pieces)} pzs</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
