/**
 * Server start-up hooks. BR-45: loads whose 7 days in the trash are over are purged every hour
 * (the Basurero screen also purges on open, so it never lists an expired load). BR-53: late
 * shipments are moved to a gap of their dock (or the end of its queue) every minute.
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

  const { rescheduleLateShipments } = await import("@/application/dock");
  const reschedule = () =>
    rescheduleLateShipments({ db: prisma })
      .then((moved) => {
        for (const m of moved)
          console.info(
            `[andenes] ${m.number} tarde → andén ${m.dock} ${m.windowStart.toISOString()}`,
          );
      })
      .catch((e) => {
        console.error("[andenes] reprogramación de embarques tarde falló", e);
        // BR-57: a failing background job shows up in the admins' news.
        void prisma.auditLog
          .create({
            data: {
              action: "SYSTEM_JOB_FAILED",
              entityType: "system",
              entityId: "reprogramar-embarques-tarde",
              metadata: { error: (e instanceof Error ? e.message : String(e)).slice(0, 500) },
            },
          })
          .catch(() => undefined);
      });
  setTimeout(reschedule, 30_000).unref();
  setInterval(reschedule, 60_000).unref();
}
