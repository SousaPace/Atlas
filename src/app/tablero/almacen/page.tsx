import type { Metadata } from "next";
import { getWarehouseDisplay } from "@/application/queries/warehouse-display";
import { boardAccess } from "@/app/lib/kiosk";
import { prisma } from "@/infrastructure/db/prisma";
import { BoardDenied } from "../denied";
import { WarehouseDisplay } from "./display";

export const metadata: Metadata = { title: "Tablero de almacén" };
export const dynamic = "force-dynamic";

/**
 * Warehouse TV display (BR-50, BR-51, BR-56): a 100" screen at the warehouse entrance for the
 * forklift drivers — the docks, every box of every truck being loaded, what is about to arrive and
 * the WIP ready for finishing / machining. One screen, no scroll, no clicks, read-only. Opens with
 * a signed-in user (warehouse.boxes.view) or the board token (?k=); not in any menu.
 */
export default async function WarehouseBoardPage({ searchParams }: PageProps<"/tablero/almacen">) {
  const { k } = await searchParams;
  if (!(await boardAccess(k, "warehouse.boxes.view"))) return <BoardDenied />;
  const data = await getWarehouseDisplay(prisma, new Date());
  return <WarehouseDisplay initial={data} k={typeof k === "string" ? k : null} />;
}
