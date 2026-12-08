import type { Metadata } from "next";
import Link from "next/link";
import { listCampaigns } from "@/application/inventory";
import { prisma } from "@/infrastructure/db/prisma";
import { CampaignStatusBadge } from "@/ui/campaign-status";
import { formatDateTime } from "@/ui/format";
import { Section } from "@/ui/section";
import { CampaignForms } from "./campaign-forms";

export const metadata: Metadata = { title: "Inventario físico" };

export default async function CampaignsPage() {
  const [campaigns, locations] = await Promise.all([
    listCampaigns(prisma),
    prisma.inventoryLocation.findMany({ orderBy: { code: "asc" } }),
  ]);
  const closed = campaigns.filter((c) => c.status === "CLOSED" && c.summary);
  const codes = [
    ...new Set(closed.flatMap((c) => c.summary!.byLocation.map((l) => l.code))),
  ].sort();
  return (
    <>
      <div className="grid items-start gap-3 xl:grid-cols-[1fr_28rem]">
        <Section title="Campañas de inventario" count={campaigns.length}>
          <table className="w-full text-sm">
            <thead>
              <tr className="bg-surface-2 text-left text-xs font-semibold text-ink-3">
                <th className="px-2 py-1">Campaña</th>
                <th className="px-2 py-1">Estado</th>
                <th className="px-2 py-1 text-right">Localizaciones</th>
                <th className="px-2 py-1 text-right">Capturas</th>
                <th className="px-2 py-1 text-right">Exactitud</th>
                <th className="px-2 py-1">Creada / cerrada</th>
              </tr>
            </thead>
            <tbody>
              {campaigns.length === 0 && (
                <tr>
                  <td colSpan={6} className="p-2 text-ink-3">
                    Sin campañas.
                  </td>
                </tr>
              )}
              {campaigns.map((c) => (
                <tr key={c.id} className="border-b border-line hover:bg-hover">
                  <td className="px-2 py-1 font-semibold">
                    <Link
                      href={`/admin/inventario-fisico/${c.id}`}
                      className="text-wait underline-offset-2 hover:underline"
                    >
                      {c.name}
                    </Link>
                  </td>
                  <td className="px-2 py-1">
                    <CampaignStatusBadge status={c.status} />
                  </td>
                  <td className="px-2 py-1 text-right">{c.locations}</td>
                  <td className="px-2 py-1 text-right">{c.captures}</td>
                  <td className="px-2 py-1 text-right font-semibold">
                    {c.summary?.total.accuracy != null ? `${c.summary.total.accuracy}%` : "—"}
                  </td>
                  <td className="px-2 py-1 whitespace-nowrap">
                    {formatDateTime(c.closedAt ?? c.createdAt)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Section>
        <CampaignForms
          locations={locations.map((l) => ({
            id: l.id,
            code: l.code,
            name: l.name,
            processCodes: l.processCodes,
            inventoryStates: l.inventoryStates,
            active: l.active,
          }))}
        />
      </div>
      <Section title="Historial de exactitud por localización (campañas cerradas)">
        {closed.length === 0 ? (
          <p className="p-2 text-sm text-ink-3">Aún no hay campañas cerradas.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="bg-surface-2 text-left text-xs font-semibold text-ink-3">
                  <th className="px-2 py-1">Localización</th>
                  {closed.map((c) => (
                    <th key={c.id} className="px-2 py-1 text-right">
                      {c.name}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {codes.map((code) => (
                  <tr key={code} className="border-b border-line">
                    <td className="px-2 py-1 font-semibold">{code}</td>
                    {closed.map((c) => {
                      const l = c.summary!.byLocation.find((x) => x.code === code);
                      const bad = l && l.accuracy !== null && l.accuracy < 95;
                      return (
                        <td
                          key={c.id}
                          className={`px-2 py-1 text-right ${bad ? "font-semibold text-hold" : ""}`}
                        >
                          {l
                            ? `${l.accuracy ?? "—"}% · ${l.netDiffPieces > 0 ? "+" : ""}${l.netDiffPieces} pzs`
                            : "—"}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="p-2 text-xs text-ink-3">
              En rojo: exactitud menor a 95 %. Permite ver localizaciones con discrepancias
              recurrentes.
            </p>
          </div>
        )}
      </Section>
    </>
  );
}
