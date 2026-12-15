import { z } from "zod";
import type { PrismaClient } from "@/generated/prisma/client";
import type { Tx } from "../db/types";

/** Validation of a shift schedule (stored as versions, see shift-schedule.ts). */
export const shiftScheduleSchema = z.object({
  timeZone: z.string().min(1),
  shifts: z.array(
    z.object({
      weekday: z.number().int().min(1).max(7),
      name: z.string().trim().min(1).max(40),
      start: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
      end: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
    }),
  ),
});

export const printingConfigSchema = z.object({
  /**
   * BROWSER: print dialog on the laptop (Zebra Windows driver). NETWORK_ZPL: raw ZPL to port 9100.
   * WINDOWS_ZPL: raw ZPL to a Windows print queue of the PC that runs the Atlas server (a Zebra
   * plugged in by USB, e.g. "ZDesigner ZT410-203dpi ZPL").
   */
  mode: z.enum(["BROWSER", "NETWORK_ZPL", "WINDOWS_ZPL"]),
  host: z.string().nullable(),
  /** WINDOWS_ZPL only: exact Windows queue name. Absent in values saved before 2026-12-14. */
  queue: z.string().trim().min(1).max(200).nullable().default(null),
  port: z.number().int().min(1).max(65535),
  dpi: z.union([z.literal(203), z.literal(300)]),
  darkness: z.number().int().min(-30).max(30),
});
export type PrintingConfig = z.infer<typeof printingConfigSchema>;

/** The Zebra the server can send to directly (network or USB queue), as shown to the operator. */
export function directZebraLabel(cfg: PrintingConfig): string | null {
  if (cfg.mode === "NETWORK_ZPL" && cfg.host) return cfg.host;
  if (cfg.mode === "WINDOWS_ZPL" && cfg.queue) return `${cfg.queue} (USB)`;
  return null;
}

export const DEFAULT_PRINTING: PrintingConfig = {
  mode: "BROWSER",
  host: null,
  queue: null,
  port: 9100,
  dpi: 203,
  darkness: 0,
};

/** Typed, validated system configuration stored in system_config (key → JSON). */
const registry = {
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
