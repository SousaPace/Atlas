import { Prisma, type PrismaClient } from "@/generated/prisma/client";
import type { Tx } from "./types";

/**
 * Price of a product at an instant (BR-36): the ACTIVE price record with the latest
 * effectiveFrom <= at. NULL when none applies — an unknown price is never 0 (D9).
 */
export async function priceAt(
  db: PrismaClient | Tx,
  productId: string,
  at: Date,
): Promise<Prisma.Decimal | null> {
  const [row] = await db.$queryRaw<{ price: string | null }[]>`
    SELECT product_price_at(${productId}::uuid, ${at})::text AS price`;
  return row?.price == null ? null : new Prisma.Decimal(row.price);
}
