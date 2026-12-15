import { listWarehouseBoxes, type BoxView } from "@/application/warehouse";
import { warehouseEnabled } from "@/app/almacen/enabled";
import { getSessionUser } from "@/app/lib/session";
import { can } from "@/domain/permissions";
import { warehouseLocations } from "@/domain/warehouse/places";
import { prisma } from "@/infrastructure/db/prisma";
import { block, xlsxResponse, type Column } from "@/infrastructure/export/xlsx";
import { formatDateTime } from "@/ui/format";

export const dynamic = "force-dynamic";

const columns: Column<BoxView>[] = [
  { header: "Rack / área", width: 14, value: (b) => b.rack },
  { header: "Lado", width: 14, value: (b) => b.side },
  { header: "Posición", value: (b) => b.position },
  { header: "Número de parte", width: 22, value: (b) => b.partNumber },
  { header: "Paso WIP (sec.)", value: (b) => b.wipStepSeq },
  { header: "Paso WIP (proceso)", width: 14, value: (b) => b.wipStepCode },
  { header: "Piezas", numFmt: "#,##0", value: (b) => b.pieces },
  { header: "Fecha añadida", width: 12, value: (b) => b.addedOn },
  { header: "Shop order", width: 12, value: (b) => b.shopOrder },
  { header: "Fecha shop order", width: 12, value: (b) => b.shopOrderDate },
  { header: "Falta", width: 40, value: (b) => b.missingFields.join(", ") || null },
  { header: "Fuera de zona", width: 30, value: (b) => b.misplaced },
  { header: "Id ARGOS", value: (b) => b.legacyArgosId },
  { header: "Id ATLAS", width: 38, value: (b) => b.id },
];

/** FG / WIP warehouse workbook: FG and WIP on separate sheets plus occupancy per place. */
export async function GET() {
  if (!warehouseEnabled()) return new Response("No disponible", { status: 404 });
  const user = await getSessionUser();
  if (!user) return new Response("Sesión terminada", { status: 401 });
  if (!can(user.role, "warehouse.boxes.view")) return new Response("Sin permiso", { status: 403 });
  const boxes = await listWarehouseBoxes(prisma);
  const now = new Date();
  const meta: [string, string][] = [
    ["Cajas", `${boxes.length} (WIP ${boxes.filter((b) => b.kind === "WIP").length} · FG ${boxes.filter((b) => b.kind === "FG").length})`],
    ["Exportado", `${formatDateTime(now)} por ${user.displayName}`],
  ];
  const places = warehouseLocations().map((l) => {
    const here = boxes.filter((b) => b.rack === l.rack && b.side === l.side);
    return {
      place: l.type === "RACK" ? `${l.rack} · ${l.side}` : l.rack,
      zone: l.zoneLabel ?? "Sin sub-área (pendiente de planta)",
      total: here.length,
      capacity: l.capacity,
      wip: here.filter((b) => b.kind === "WIP").length,
      fg: here.filter((b) => b.kind === "FG").length,
      incomplete: here.filter((b) => b.missingFields.length).length,
      misplaced: here.filter((b) => b.misplaced).length,
    };
  });
  type Place = (typeof places)[number];
  const kindSheet = (kind: "FG" | "WIP") => ({
    name: kind,
    title: `Almacén · ${kind}`,
    meta,
    blocks: [block<BoxView>({ rows: boxes.filter((b) => b.kind === kind), columns, empty: "Sin cajas." })],
  });
  return xlsxResponse({
    fileName: `almacen-${now.toISOString().slice(0, 10)}`,
    sheets: [
      kindSheet("FG"),
      kindSheet("WIP"),
      {
        name: "Por lugar",
        title: "Almacén · ocupación por lugar",
        meta,
        blocks: [
          block<Place>({
            rows: places,
            columns: [
              { header: "Lugar", width: 16, value: (p) => p.place },
              { header: "Zona", width: 36, value: (p) => p.zone },
              { header: "Cajas", numFmt: "#,##0", value: (p) => p.total },
              { header: "Capacidad", value: (p) => p.capacity ?? "sin definir" },
              { header: "WIP", value: (p) => p.wip },
              { header: "FG", value: (p) => p.fg },
              { header: "Incompletas", value: (p) => p.incomplete },
              { header: "Fuera de zona", value: (p) => p.misplaced },
            ],
          }),
        ],
      },
    ],
  });
}
