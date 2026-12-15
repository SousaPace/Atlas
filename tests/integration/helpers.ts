import { randomUUID } from "node:crypto";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@/generated/prisma/client";
import type { Actor } from "@/domain/load/snapshot";
import type { Role } from "@/domain/states";
import { publishProductRoute } from "@/application/product-routes";
import type { Deps } from "@/application/deps";

export function testDb(): PrismaClient {
  return new PrismaClient({
    // Same session time zone as the app (see src/infrastructure/db/prisma.ts).
    adapter: new PrismaPg({
      connectionString: process.env.DATABASE_URL!,
      options: "-c TimeZone=UTC",
    }),
  });
}

/** Wipes every table (TRUNCATE bypasses the row-level append-only triggers). */
export async function resetDb(db: PrismaClient) {
  const tables = await db.$queryRaw<{ tablename: string }[]>`
    SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'`;
  await db.$executeRawUnsafe(
    `TRUNCATE ${tables.map((t) => `"${t.tablename}"`).join(", ")} RESTART IDENTITY CASCADE`,
  );
  const seqs = await db.$queryRaw<{ sequencename: string }[]>`
    SELECT sequencename FROM pg_sequences WHERE schemaname = 'public'`;
  for (const q of seqs)
    await db.$executeRawUnsafe(`ALTER SEQUENCE "${q.sequencename}" RESTART WITH 1`);
}

export type Fixture = {
  users: Record<"admin" | "cc" | "cc2" | "qa" | "fork" | "rcv" | "wh", Actor>;
  partNumber: string;
};

async function user(db: PrismaClient, username: string, role: Role): Promise<Actor> {
  const u = await db.user.create({
    data: { username, displayName: username, passwordHash: "x", role },
  });
  return { userId: u.id, role, displayName: username };
}

/** Users for every role, processes 100/200/300/900, PN-1001 (100→200→300→900) and PN-2002 (100→200). */
export async function seedBasics(db: PrismaClient): Promise<Fixture> {
  const users = {
    admin: await user(db, "admin", "ADMIN"),
    cc: await user(db, "cc", "CYCLE_COUNTER"),
    cc2: await user(db, "cc2", "CYCLE_COUNTER"),
    qa: await user(db, "qa", "QUALITY"),
    fork: await user(db, "fork", "FORKLIFT"),
    rcv: await user(db, "rcv", "RCV"), // legacy role (BR-44): read-only
    wh: await user(db, "wh", "WAREHOUSE"),
  };
  await db.process.createMany({
    data: [
      { code: "100", name: "Inyección", targetMinutes: 60 },
      { code: "200", name: "Granallado", targetMinutes: 45 },
      { code: "300", name: "Maquinado", targetMinutes: 90 },
      { code: "900", name: "Inspección final", targetMinutes: 30 },
    ],
  });
  await db.product.create({
    data: { partNumber: "PN-1001", description: "Carcasa", prices: initialPrice("12.5") },
  });
  await publishProductRoute({ db }, users.admin, {
    clientActionId: randomUUID(),
    partNumber: "PN-1001",
    // Test codes double as routing_seq: the step with routing_seq 900 requires Quality (BR-05).
    steps: [100, 200, 300, 900].map((n) => ({ processCode: String(n), routingSeq: n })),
  });
  await db.product.create({
    data: { partNumber: "PN-2002", description: "Tapa", prices: initialPrice("4") },
  });
  await publishProductRoute({ db }, users.admin, {
    clientActionId: randomUUID(),
    partNumber: "PN-2002",
    steps: [100, 200].map((n) => ({ processCode: String(n), routingSeq: n })),
  });
  return { users, partNumber: "PN-1001" };
}

export const id = () => randomUUID();

/** Initial price record, in force for all history (BR-36). */
export const initialPrice = (unitPrice: string) => ({
  create: { unitPrice, effectiveFrom: new Date(0), reason: "Precio inicial" },
});

/**
 * BR-47: a load enters the warehouse only placed in boxes. Test shortcut: all its pieces in one
 * box in area AD21 (FG, no positions). Same errors as the real flow (state, role, HOLD).
 */
export async function enterWarehouse(
  /** The test's db, or its deps when the test controls the clock. */
  target: PrismaClient | Deps,
  who: Actor,
  loadCode: string,
  boxes?: { rack: string; side: string; position?: string; pieces: number; copies: number }[],
) {
  const { enterWarehouseUseCase } = await import("@/application/warehouse-entry");
  const deps: Deps = "db" in target ? target : { db: target };
  const load = await deps.db.load.findUniqueOrThrow({ where: { code: loadCode } });
  return enterWarehouseUseCase(deps, who, {
    clientActionId: randomUUID(),
    loadCode,
    expectedVersion: load.version,
    boxes: boxes ?? [{ rack: "AD21", side: "AD21", pieces: load.quantity, copies: 1 }],
  });
}

/**
 * BR-52: a shipment leaves only after every load was scanned onto the truck at the dock and the
 * confirmation sheet was printed. Test shortcut: schedules it today at dock 4, 00:00–00:01 (the
 * earliest window, so the dock works on it first), the forklift scans every item, WAREHOUSE
 * prints. Uses the real use cases.
 */
export async function readyToShip(target: PrismaClient | Deps, shipmentId: string) {
  const { scheduleShipmentUseCase } = await import("@/application/shipments");
  const { loadAtDockUseCase, recordConfirmationPrintUseCase } = await import("@/application/dock");
  const { plantDateOf } = await import("@/domain/shifts");
  const deps: Deps = "db" in target ? target : { db: target };
  const actor = async (username: string): Promise<Actor> => {
    const u = await deps.db.user.findUniqueOrThrow({ where: { username } });
    return { userId: u.id, role: u.role as Role, displayName: u.displayName };
  };
  const [wh, fork] = [await actor("wh"), await actor("fork")];
  const now = deps.clock?.() ?? new Date();
  await scheduleShipmentUseCase(deps, wh, {
    clientActionId: randomUUID(),
    shipmentId,
    schedule: {
      dock: 4,
      date: plantDateOf(now, "America/Mexico_City"),
      start: "00:00",
      end: "00:01",
    },
  });
  const items = await deps.db.shipmentItem.findMany({ where: { shipmentId } });
  for (const i of items) {
    await loadAtDockUseCase(deps, fork, {
      clientActionId: randomUUID(),
      dock: 4,
      loadCode: i.loadCodeSnapshot,
    });
  }
  await recordConfirmationPrintUseCase(deps, wh, { clientActionId: randomUUID(), shipmentId });
}
