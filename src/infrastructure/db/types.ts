import type { PrismaClient } from "@/generated/prisma/client";

/** Interactive transaction client. */
export type Tx = Omit<
  PrismaClient,
  "$connect" | "$disconnect" | "$on" | "$transaction" | "$extends"
>;
