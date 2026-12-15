import type { PrismaClient } from "@/generated/prisma/client";
import type { CatalogReason } from "@/ui/load-actions";

/** Active catalog reasons for the floor (BR-39), in the configured order. */
export async function activeReasons(db: PrismaClient): Promise<CatalogReason[]> {
  return db.reason.findMany({
    where: { active: true },
    orderBy: [{ category: "asc" }, { sortOrder: "asc" }, { label: "asc" }],
    select: { id: true, category: true, label: true },
  });
}
