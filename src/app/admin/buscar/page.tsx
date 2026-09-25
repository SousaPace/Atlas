import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { searchLoads } from "@/application/queries/admin";
import { prisma } from "@/infrastructure/db/prisma";
import { LoadTable } from "@/ui/load-table";
import { Section } from "@/ui/section";

export const metadata: Metadata = { title: "Buscar" };

export default async function SearchPage({ searchParams }: PageProps<"/admin/buscar">) {
  const { q } = await searchParams;
  const query = typeof q === "string" ? q : "";
  const { exact, rows } = await searchLoads(prisma, query);
  // A scanned/typed Load ID opens the load directly.
  if (exact && rows.length === 1) redirect(`/admin/cargas/${exact}`);
  return (
    <Section title={`Resultados para “${query}”`} count={rows.length}>
      <LoadTable
        rows={rows}
        empty="Sin coincidencias por Load ID, Shop Order ni número de parte."
      />
    </Section>
  );
}
