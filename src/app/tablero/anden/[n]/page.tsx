import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getDockBoard } from "@/application/dock";
import { boardAccess } from "@/app/lib/kiosk";
import { SHIPPING_DOCKS } from "@/domain/shipping";
import { prisma } from "@/infrastructure/db/prisma";
import { BoardDenied } from "../../denied";
import { DockDisplay } from "./dock-display";

export const metadata: Metadata = { title: "Andén" };
export const dynamic = "force-dynamic";

/**
 * Dock TV (BR-52): one per dock, one screen, no scroll, no clicks. Which dock, which customer,
 * the attention window with its countdown, the loading progress and every box planned for that
 * truck, ticked off as they are scanned onto it. Updates every 3 s without reloading.
 */
export default async function DockBoardPage({
  params,
  searchParams,
}: PageProps<"/tablero/anden/[n]">) {
  const { n } = await params;
  const dock = Number(n);
  if (!Number.isInteger(dock) || dock < 1 || dock > SHIPPING_DOCKS) notFound();
  const { k } = await searchParams;
  if (!(await boardAccess(k, "warehouse.boxes.view"))) return <BoardDenied />;
  const b = await getDockBoard(prisma, dock, new Date());
  return <DockDisplay initial={b} k={typeof k === "string" ? k : null} />;
}
