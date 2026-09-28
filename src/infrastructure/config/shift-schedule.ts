import {
  DEFAULT_SHIFT_SCHEDULE,
  plantDateOf,
  plantTimeZone,
  scheduleOn,
  type ScheduleHistory,
  type ShiftSchedule,
} from "@/domain/shifts";
import type { PrismaClient } from "@/generated/prisma/client";
import type { Tx } from "../db/types";
import { shiftScheduleSchema } from "./system-config";

const BASELINE = "1970-01-01";

/**
 * Shift schedule history (BR-41): ACTIVE versions by effective date. Invalid rows are skipped
 * (and logged); with no version at all the agreed default applies (BR-01).
 */
export async function getShiftHistory(db: PrismaClient | Tx): Promise<ScheduleHistory> {
  const rows = await db.shiftScheduleVersion.findMany({
    where: { status: "ACTIVE" },
    orderBy: { effectiveFrom: "asc" },
  });
  const versions = rows.flatMap((r) => {
    const parsed = shiftScheduleSchema.safeParse({ timeZone: r.timeZone, shifts: r.shifts });
    if (!parsed.success) {
      console.error(
        `[config] invalid shift schedule version ${r.id}, ignored`,
        parsed.error.issues,
      );
      return [];
    }
    return [{ effectiveFrom: r.effectiveFrom.toISOString().slice(0, 10), schedule: parsed.data }];
  });
  // Before the first configured version, the agreed default applies (BR-01) — never a later one.
  if (!versions.length || versions[0].effectiveFrom > BASELINE)
    versions.unshift({ effectiveFrom: BASELINE, schedule: DEFAULT_SHIFT_SCHEDULE });
  return versions;
}

/** Schedule in force at an instant (default: now). */
export async function getShiftSchedule(
  db: PrismaClient | Tx,
  at = new Date(),
): Promise<ShiftSchedule> {
  const history = await getShiftHistory(db);
  return scheduleOn(history, plantDateOf(at, plantTimeZone(history)));
}

export async function getPlantTimeZone(db: PrismaClient | Tx): Promise<string> {
  return plantTimeZone(await getShiftHistory(db));
}
