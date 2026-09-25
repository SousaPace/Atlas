import { prisma } from "@/infrastructure/db/prisma";

export const dynamic = "force-dynamic";

/** Liveness + DB connectivity check for monitoring and deployment smoke tests. */
export async function GET() {
  try {
    await prisma.$queryRaw`SELECT 1`;
    return Response.json({ status: "ok", db: "up", dataMode: process.env.DATA_MODE ?? "MOCK" });
  } catch (error) {
    console.error("[health] database check failed", error);
    return Response.json({ status: "degraded", db: "down" }, { status: 503 });
  }
}
