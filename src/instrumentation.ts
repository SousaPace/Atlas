/**
 * Server start-up hooks. BR-45: loads whose 7 days in the trash are over are purged every hour
 * (the Basurero screen also purges on open, so it never lists an expired load).
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { purgeExpiredTrash } = await import("@/application/load-trash");
  const { prisma } = await import("@/infrastructure/db/prisma");
  const HOUR_MS = 60 * 60 * 1000;
  const tick = () =>
    purgeExpiredTrash({ db: prisma })
      .then((codes) => {
        if (codes.length) console.info(`[trash] eliminadas por vencimiento: ${codes.join(", ")}`);
      })
      .catch((e) => console.error("[trash] purga automática falló", e));
  setTimeout(tick, 60_000).unref();
  setInterval(tick, HOUR_MS).unref();
}
