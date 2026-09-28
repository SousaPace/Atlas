import { Prisma, type PrismaClient } from "@/generated/prisma/client";
import type { Tx } from "./types";

/**
 * Price of a product at an instant (BR-36): the ACTIVE price record with the latest
 * effectiveFrom <= at. Zero when none applies (a product must always have an initial price).
 */
export async function priceAt(
  db: PrismaClient | Tx,
  productId: string,
  at: Date,
): Promise<Prisma.Decimal> {
  const [row] = await db.$queryRaw<{ price: string | null }[]>`
    SELECT product_price_at(${productId}::uuid, ${at})::text AS price`;
  return new Prisma.Decimal(row?.price ?? 0);
}
