import { z } from "zod";
import type { PrismaClient } from "@/generated/prisma/client";
import { DEFAULT_SHIFT_SCHEDULE, type ShiftSchedule } from "@/domain/shifts";
import type { Tx } from "../db/types";

/** Typed, validated system configuration stored in system_config (key → JSON). */
const shiftScheduleSchema = z.object({
  timeZone: z.string().min(1),
  shifts: z.array(
    z.object({
      weekday: z.number().int().min(1).max(7),
      name: z.string().min(1),
      start: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
      end: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
    }),
  ),
});

export const printingConfigSchema = z.object({
  /** BROWSER: print dialog on the laptop (Zebra Windows driver). NETWORK_ZPL: raw ZPL to port 9100. */
  mode: z.enum(["BROWSER", "NETWORK_ZPL"]),
  host: z.string().nullable(),
  port: z.number().int().min(1).max(65535),
  dpi: z.union([z.literal(203), z.literal(300)]),
  darkness: z.number().int().min(-30).max(30),
});
export type PrintingConfig = z.infer<typeof printingConfigSchema>;

export const DEFAULT_PRINTING: PrintingConfig = {
  mode: "BROWSER",
  host: null,
  port: 9100,
  dpi: 203,
  darkness: 0,
};

const registry = {
  shifts: { schema: shiftScheduleSchema, fallback: DEFAULT_SHIFT_SCHEDULE as ShiftSchedule },
  printing: { schema: printingConfigSchema, fallback: DEFAULT_PRINTING },
} as const;

export type ConfigKey = keyof typeof registry;
export type ConfigValue<K extends ConfigKey> = z.infer<(typeof registry)[K]["schema"]>;

/** Reads a config value; invalid or missing values fall back to safe defaults (and are logged). */
export async function getConfig<K extends ConfigKey>(
  db: PrismaClient | Tx,
  key: K,
): Promise<ConfigValue<K>> {
  const row = await db.systemConfig.findUnique({ where: { key } });
  const entry = registry[key];
  if (!row) return entry.fallback as ConfigValue<K>;
  const parsed = entry.schema.safeParse(row.value);
  if (!parsed.success) {
    console.error(`[config] invalid value for "${key}", using default`, parsed.error.issues);
    return entry.fallback as ConfigValue<K>;
  }
  return parsed.data as ConfigValue<K>;
}
