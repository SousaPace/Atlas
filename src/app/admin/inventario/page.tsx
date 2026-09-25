import type { Metadata } from "next";
import Link from "next/link";
import { getInventory } from "@/application/queries/admin";
import { prisma } from "@/infrastructure/db/prisma";
import { formatQty } from "@/ui/format";
import { LoadTable } from "@/ui/load-table";
import { Section } from "@/ui/section";

export const metadata: Metadata = { title: "Inventario" };

const STAGES = [
  ["", "Todas las etapas"],
  ["PRODUCTION", "Producción"],
  ["PRE_WAREHOUSE", "Pre-almacén"],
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
  const select = "h-9 rounded border-2 border-ink bg-white px-2 text-sm";
  return (
    <>
      <form className="flex flex-wrap items-end gap-2 rounded border border-line bg-panel p-2">
        <label className="flex flex-col text-xs font-bold uppercase text-ink-2">
          Etapa
          <select name="etapa" defaultValue={filter.stage ?? ""} className={select}>
            {STAGES.map(([v, l]) => (
              <option key={v} value={v}>
                {l}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col text-xs font-bold uppercase text-ink-2">
          Número de parte
          <select name="pn" defaultValue={filter.partNumber ?? ""} className={select}>
            <option value="">Todos</option>
            {inv.options.partNumbers.map((p) => (
              <option key={p}>{p}</option>
            ))}
          </select>
        </label>
        <label className="flex flex-col text-xs font-bold uppercase text-ink-2">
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
        <label className="flex items-center gap-1 pb-2 text-sm">
          <input type="checkbox" name="cerradas" value="1" defaultChecked={filter.includeClosed} />
          Incluir vacías/cerradas
        </label>
        <button className="h-9 rounded bg-brand px-3 text-sm font-bold text-brand-ink">
          Filtrar
        </button>
        <Link href="/admin/inventario" className="pb-2 text-sm text-wait underline">
          Limpiar
        </Link>
        <div className="ml-auto text-right">
          <div className="text-xs font-bold uppercase text-ink-2">Total</div>
          <div className="text-xl font-black">
            {formatQty(inv.totals.pieces)} pzs · {inv.totals.loads} cargas
          </div>
        </div>
      </form>
      <div className="grid gap-3 lg:grid-cols-2">
        <Section title="Por número de parte">
          <Totals rows={inv.byPartNumber} />
        </Section>
        <Section title="Por ubicación / proceso">
          <Totals rows={inv.byLocation} />
        </Section>
      </div>
      <Section title="Cargas" count={inv.rows.length}>
        {inv.truncated && (
          <p className="p-2 text-sm font-bold text-warn">
            Se muestran las primeras 1000. Filtra para acotar.
          </p>
        )}
        <LoadTable rows={inv.rows} />
      </Section>
    </>
  );
}

function Totals({ rows }: { rows: { key: string; loads: number; pieces: number }[] }) {
  if (rows.length === 0) return <p className="p-2 text-sm text-ink-3">Sin datos.</p>;
  return (
    <table className="w-full text-sm">
      <tbody>
        {rows.map((r) => (
          <tr key={r.key} className="border-b border-line">
            <td className="px-2 py-1">{r.key}</td>
            <td className="px-2 py-1 text-right text-ink-2">{r.loads} cargas</td>
            <td className="px-2 py-1 text-right font-bold">{formatQty(r.pieces)} pzs</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
