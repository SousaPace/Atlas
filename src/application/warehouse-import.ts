import { z } from "zod";
import { missingFields, type BoxData } from "@/domain/warehouse/box";
import { misplaced, placeExists } from "@/domain/warehouse/places";
import type { PrismaClient } from "@/generated/prisma/client";
import { boxData } from "./warehouse";

/**
 * Import of Argos' warehouse_box backup (docs/WAREHOUSE.md §Migración). Idempotent: each Argos
 * row is matched by legacy_argos_id, so running it again creates nothing new; a row Argos changed
 * since the last run is updated with an IMPORT movement holding before / after. Nothing is
 * invented: empty fields stay null (incomplete boxes stay incomplete) and no box is linked to a
 * load. Boxes captured in Atlas (legacy_argos_id null) are never touched.
 */

const date = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}/)
  .transform((s) => s.slice(0, 10))
  .nullable();
const int = z.union([z.number(), z.string()]).transform(Number).pipe(z.number().int()).nullable();

export const argosRowSchema = z.object({
  id: z.union([z.string(), z.number()]).transform((v) => BigInt(v)),
  kind: z.enum(["WIP", "FG"]),
  part_number: z.string().nullable(),
  wip_step_code: z.string().nullable(),
  wip_step_seq: int,
  rack: z.string(),
  side: z.string(),
  position: int,
  pieces: int,
  added_on: date,
  shop_order: z.string().nullable(),
  shop_order_date: date,
  created_at: z.string(),
  updated_at: z.string().nullable(),
  removed_at: z.string().nullable(),
  removed_reason: z.string().nullable(),
});
export type ArgosRow = z.infer<typeof argosRowSchema>;

export const argosBackupSchema = z.object({
  table: z.literal("warehouse_box"),
  takenAt: z.string(),
  rows: z.array(z.unknown()),
});

export function argosRowData(r: ArgosRow): BoxData {
  const blank = (s: string | null) => (s?.trim() ? s : null);
  return {
    kind: r.kind,
    partNumber: blank(r.part_number),
    wipStepCode: blank(r.wip_step_code),
    wipStepSeq: r.wip_step_seq,
    rack: r.rack,
    side: r.side,
    position: r.position,
    pieces: r.pieces,
    addedOn: r.added_on,
    shopOrder: blank(r.shop_order),
    shopOrderDate: r.shop_order_date,
  };
}

const toDate = (s: string | null) => (s ? new Date(`${s}T00:00:00.000Z`) : null);
const instant = (s: string | null) => (s ? new Date(s) : null);

export type ImportResult = {
  rows: number;
  created: number;
  updated: number;
  unchanged: number;
  /** Rows whose rack / side is not a place of the plan (imported as they are, warned). */
  unknownPlaces: { legacyArgosId: string; rack: string; side: string }[];
};

export async function importArgosWarehouse(
  db: PrismaClient,
  rawRows: unknown[],
  opts: { apply: boolean; source: string },
): Promise<ImportResult> {
  const rows = rawRows.map((r, i) => {
    const p = argosRowSchema.safeParse(r);
    if (!p.success) throw new Error(`Fila ${i + 1} del respaldo inválida: ${p.error.message}`);
    return p.data;
  });
  const ids = rows.map((r) => r.id);
  if (new Set(ids.map(String)).size !== ids.length) throw new Error("Ids de ARGOS repetidos.");

  const existing = new Map(
    (await db.warehouseBox.findMany({ where: { legacyArgosId: { in: ids } } })).map((b) => [
      String(b.legacyArgosId),
      b,
    ]),
  );
  const result: ImportResult = {
    rows: rows.length,
    created: 0,
    updated: 0,
    unchanged: 0,
    unknownPlaces: rows
      .filter((r) => !placeExists(r.rack, r.side))
      .map((r) => ({ legacyArgosId: String(r.id), rack: r.rack, side: r.side })),
  };

  const now = new Date();
  const work: ((tx: Parameters<Parameters<PrismaClient["$transaction"]>[0]>[0]) => Promise<void>)[] =
    [];
  for (const r of rows) {
    const data = argosRowData(r);
    const removal = { removedAt: instant(r.removed_at), removedReason: r.removed_reason };
    const columns = {
      ...data,
      addedOn: toDate(data.addedOn),
      shopOrderDate: toDate(data.shopOrderDate),
      ...removal,
    };
    const prev = existing.get(String(r.id));
    if (!prev) {
      result.created++;
      work.push(async (tx) => {
        const box = await tx.warehouseBox.create({
          data: {
            legacyArgosId: r.id,
            ...columns,
            createdAt: new Date(r.created_at),
            updatedAt: instant(r.updated_at),
          },
        });
        await tx.warehouseBoxMovement.create({
          data: {
            boxId: box.id,
            type: "IMPORT",
            occurredAt: now,
            after: JSON.parse(JSON.stringify({ ...data, ...removal })),
            reason: `Importada de ARGOS (id ${r.id}) · ${opts.source}`,
          },
        });
      });
      continue;
    }
    const before = { ...boxData(prev), removedAt: prev.removedAt, removedReason: prev.removedReason };
    const after = { ...data, ...removal };
    if (JSON.stringify(before) === JSON.stringify(after)) {
      result.unchanged++;
      continue;
    }
    result.updated++;
    work.push(async (tx) => {
      await tx.warehouseBox.update({
        where: { id: prev.id },
        data: { ...columns, updatedAt: instant(r.updated_at), version: { increment: 1 } },
      });
      await tx.warehouseBoxMovement.create({
        data: {
          boxId: prev.id,
          type: "IMPORT",
          occurredAt: now,
          before: JSON.parse(JSON.stringify(before)),
          after: JSON.parse(JSON.stringify(after)),
          reason: `Actualizada desde ARGOS (id ${r.id}) · ${opts.source}`,
        },
      });
    });
  }

  if (opts.apply && work.length) {
    await db.$transaction(
      async (tx) => {
        for (const w of work) await w(tx);
      },
      { maxWait: 10_000, timeout: 600_000 },
    );
  }
  return result;
}

/** Figures to reconcile Argos and Atlas (docs/WAREHOUSE.md §Conciliación). Active boxes only. */
export function reconciliation(boxes: BoxData[]) {
  const by = <K extends string>(key: (b: BoxData) => K) => {
    const m: Record<string, number> = {};
    for (const b of boxes) m[key(b)] = (m[key(b)] ?? 0) + 1;
    return Object.fromEntries(Object.entries(m).sort(([a], [b]) => a.localeCompare(b)));
  };
  const pieces = (k?: string) =>
    boxes.filter((b) => !k || b.kind === k).reduce((s, b) => s + (b.pieces ?? 0), 0);
  return {
    boxes: boxes.length,
    wip: boxes.filter((b) => b.kind === "WIP").length,
    fg: boxes.filter((b) => b.kind === "FG").length,
    pieces: pieces(),
    piecesWip: pieces("WIP"),
    piecesFg: pieces("FG"),
    partNumbers: new Set(boxes.map((b) => b.partNumber).filter(Boolean)).size,
    misplaced: boxes.filter((b) => misplaced(b)).length,
    incomplete: boxes.filter((b) => missingFields(b).length > 0).length,
    byRackSideKind: by((b) => `${b.rack}·${b.side}·${b.kind}`),
  };
}
