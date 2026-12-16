"use server";

import { revalidatePath } from "next/cache";
import { markNewsRead } from "@/application/queries/news";
import { requirePermission } from "@/app/lib/session";
import { prisma } from "@/infrastructure/db/prisma";

/** BR-57: everything up to now becomes read for this user (others keep their own mark). */
export async function markAllNewsReadAction() {
  const user = await requirePermission("news.view");
  await markNewsRead(prisma, user.userId, new Date());
  revalidatePath("/admin", "layout");
}
