import { revalidatePath } from "next/cache";
import { runAdminConfigCommand } from "@/application/configuration/admin-api";
import { prisma } from "@/infrastructure/db/prisma";

export const dynamic = "force-dynamic";

/** OLYMPUS → Atlas configuration commands (OLY-019). Logic and auth in admin-api.ts. */
export async function POST(req: Request, ctx: RouteContext<"/api/v1/admin/config/[command]">) {
  const { command } = await ctx.params;
  const body: unknown = await req.json().catch(() => null);
  const res = await runAdminConfigCommand(
    { db: prisma },
    {
      command: decodeURIComponent(command),
      authorization: req.headers.get("authorization"),
      actorId: req.headers.get("x-olympus-actor"),
      body,
      tokenSha256: process.env.OLYMPUS_SERVICE_TOKEN_SHA256,
    },
  );
  // Catalog, prices, targets… feed every screen: drop any cached render after a change.
  if (res.body.ok) revalidatePath("/", "layout");
  return Response.json(res.body, { status: res.status });
}
