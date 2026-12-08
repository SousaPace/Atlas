/**
 * Development seed: SIMULATED data (DATA_MODE=MOCK). Refuses to run against REAL data.
 * Loads are produced through the real use cases, so every stage has genuine events,
 * seals and audit entries. A fake clock spreads activity over the last days.
 */
import { config } from "dotenv";
import { randomUUID } from "node:crypto";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../src/generated/prisma/client";
import { createLoadUseCase } from "../src/application/create-load";
import { executeLoadCommand } from "../src/application/load-commands";
import { linkLoadsUseCase, reworkUseCase } from "../src/application/load-operations";
import { registerReturnUseCase } from "../src/application/returns";
import {
  addShipmentItemUseCase,
  confirmShipmentUseCase,
  createShipmentUseCase,
} from "../src/application/shipments";
import { publishProductRoute } from "../src/application/product-routes";
import type { LoadCommand } from "../src/domain/load/commands";
import type { Actor } from "../src/domain/load/snapshot";
import type { Role } from "../src/domain/states";
import { DEFAULT_SHIFT_SCHEDULE } from "../src/domain/shifts";
import { hashPassword } from "../src/infrastructure/auth/password";
import { DEFAULT_PRINTING } from "../src/infrastructure/config/system-config";

config({ quiet: true });

if (process.env.DATA_MODE === "REAL") {
  console.error("Seed refused: DATA_MODE=REAL. The seed only creates simulated data.");
  process.exit(1);
}

const db = new PrismaClient({
  adapter: new PrismaPg({
    connectionString: process.env.DATABASE_URL!,
    options: "-c TimeZone=UTC",
  }),
});
const PASSWORD = process.env.SEED_PASSWORD ?? "planta123";

/** Never write simulated data into a database that holds the REAL catalog (B6). */
async function assertNotRealDatabase() {
  const mode = await db.systemConfig.findUnique({ where: { key: "dataMode" } });
  if (mode?.value === "REAL") {
    console.error("Seed refused: this database is marked DATA_MODE=REAL (real catalog imported).");
    process.exit(1);
  }
}

// Fake clock: starts 6 days ago and advances with every operation.
let clock = Date.now() - 6 * 24 * 3600_000;
const tick = (minutes: number) => (clock += minutes * 60_000);
const deps = { db, clock: () => new Date(clock) };

async function user(username: string, displayName: string, role: Role): Promise<Actor> {
  const u = await db.user.create({
    data: { username, displayName, role, passwordHash: await hashPassword(PASSWORD) },
  });
  return { userId: u.id, role, displayName };
}

async function main() {
  await assertNotRealDatabase();
  if ((await db.user.count()) > 0) {
    console.error(
      "The database already has data. Use `pnpm db:reset` to recreate it from scratch.",
    );
    process.exit(1);
  }

  const admin = await user("admin", "Admin Planta", "ADMIN");
  await user("consulta1", "Consulta Gerencia", "ADMIN_READONLY");
  const cc = await user("cc1", "Carlos Ruiz", "CYCLE_COUNTER");
  const cc2 = await user("cc2", "Diana López", "CYCLE_COUNTER");
  const qa = await user("calidad1", "Laura Méndez", "QUALITY");
  const fork = await user("monta1", "Jorge Salas", "FORKLIFT");
  const wh = await user("almacen1", "Rosa Treviño", "WAREHOUSE");
  // BR-44: no RCV user — RCV is done on paper by Quality, outside ATLAS.

  // BR-41: the agreed schedule (BR-01) as the first version, in force for all history.
  await db.shiftScheduleVersion.create({
    data: {
      effectiveFrom: new Date("1970-01-01"),
      timeZone: DEFAULT_SHIFT_SCHEDULE.timeZone,
      shifts: DEFAULT_SHIFT_SCHEDULE.shifts,
      note: "Horario inicial",
      createdById: admin.userId,
    },
  });
  await db.systemConfig.createMany({
    data: [
      { key: "printing", value: DEFAULT_PRINTING, updatedById: admin.userId },
      // B6: the database itself says it holds SIMULATED data; the real catalog importer
      // refuses to write into it.
      { key: "dataMode", value: "MOCK", updatedById: admin.userId },
    ],
  });

  // Plant operations as listed in the plant's sequence sheet (secuencias.xlsx, 2026-10-09): one
  // process per row, code = sequence (+ letter where the sequence repeats), name = the sheet's
  // operation (and its Spanish name). targetMinutes are SIMULATED.
  await db.process.createMany({
    data: [
      { code: "100", name: "DC mach (máquina)", targetMinutes: 60 },
      { code: "200", name: "trim (troquel)", targetMinutes: 30 },
      { code: "299", name: "system generated inventory" }, // n/a: SYSTEM step (BR-48)
      { code: "300A", name: "sandfile (retrabajo)", targetMinutes: 45 },
      { code: "300B", name: "drum blast machine", targetMinutes: 40 },
      { code: "301", name: "sandfile die cast (retrabajo)", targetMinutes: 45 },
      { code: "325A", name: "sandfile (retrabajo)", targetMinutes: 45 },
      { code: "325B", name: "rotoblast (granalla)", targetMinutes: 40 },
      { code: "325C", name: "cnc maquinado (maquinado)", targetMinutes: 90 },
      { code: "325D", name: "ded drill-ream", targetMinutes: 30 },
      { code: "350A", name: "ream machine (rimadora)", targetMinutes: 30 },
      { code: "350B", name: "lathe", targetMinutes: 60 },
      { code: "350C", name: "cnc brother", targetMinutes: 90 },
      { code: "350D", name: "inspeccion machine", targetMinutes: 20 },
      { code: "375A", name: "vibratory", targetMinutes: 60 },
      { code: "375B", name: "inspeccion machine", targetMinutes: 20 },
      { code: "380", name: "inspect die cast (inspeccion de casting)", targetMinutes: 20 },
      { code: "381", name: "pack (empaque)", targetMinutes: 20 },
      { code: "400", name: "os paint (pintura)", targetMinutes: 240 },
      { code: "425A", name: "inspect (inspeccion)", targetMinutes: 20 },
      { code: "425B", name: "drill y tap taladro", targetMinutes: 40 },
      { code: "900", name: "fg (producto terminado)", targetMinutes: 30 },
    ],
  });

  // MOCK part numbers with routes built from the plant's sequences; routing_seq = the numeric
  // part of the code (may repeat inside a route). 299 (SYSTEM) is left out: routes with SYSTEM
  // steps cannot create loads until BR-48 is decided.
  const products: [string, string, string, string[]][] = [
    ["AL-4471-A", "Carcasa transmisión", "38.50", ["100", "200", "300A", "325C", "381", "900"]],
    ["AL-5520-B", "Tapa de válvulas", "12.75", ["100", "200", "300A", "900"]],
    [
      "AL-3308-C",
      "Soporte motor",
      "21.10",
      ["100", "200", "301", "325B", "350C", "375B", "400", "900"],
    ],
    ["AL-7710-D", "Brida simple", "4.20", ["100", "200", "380"]], // no 900: straight to warehouse (BR-18)
    [
      "AL-9902-E",
      "Cuerpo bomba",
      "55.00",
      ["100", "200", "300B", "325D", "350A", "350B", "375A", "425B", "900"],
    ],
  ];
  for (const [partNumber, description, unitPrice, route] of products) {
    await db.product.create({
      data: {
        partNumber,
        description,
        prices: {
          create: {
            unitPrice,
            effectiveFrom: new Date(0),
            reason: "Precio inicial",
            createdById: admin.userId,
          },
        },
      },
    });
    // Quality comes from the step rule (routing_seq 900).
    await publishProductRoute(deps, admin, {
      clientActionId: randomUUID(),
      partNumber,
      steps: route.map((processCode) => ({ processCode, routingSeq: parseInt(processCode) })),
    });
  }

  // Physical inventory locations (MOCK scopes: which ATLAS material is expected in each).
  await db.inventoryLocation.createMany({
    data: [
      { code: "DC01", name: "INYECTADO", processCodes: ["100"] },
      {
        code: "AD13",
        name: "ACABADO Y GRANALLA",
        processCodes: ["200", "300A", "300B", "301", "325A", "325B", "375A"],
      },
      {
        code: "AD32",
        name: "MAQUINADO",
        processCodes: ["325C", "325D", "350A", "350B", "350C", "425B"],
      },
      {
        code: "AD29",
        name: "ALMACÉN MAQUINADO",
        processCodes: ["350D", "375B", "380", "381", "400", "425A", "900"],
      },
      { code: "AD20", name: "ALMACÉN FG", inventoryStates: ["PRE_WAREHOUSE", "WAREHOUSE"] },
    ],
  });

  const target = new Date();
  await db.productionTarget.createMany({
    data: [
      { period: "DAY", quantity: 2400, effectiveFrom: target },
      { period: "WEEK", quantity: 14000, effectiveFrom: target },
      { period: "MONTH", quantity: 56000, effectiveFrom: target },
    ],
  });

  // ── loads at realistic stages ──
  async function create(partNumber: string, shopOrderNumber: string, quantity: number) {
    tick(25);
    const r = await createLoadUseCase(deps, cc, {
      clientActionId: randomUUID(),
      partNumber,
      shopOrderNumber,
      quantity,
    });
    tick(3);
    await run(cc, r.code, { type: "RECORD_TICKET_PRINT", copies: 1, format: "BROWSER_100x150" });
    return r.code;
  }
  async function run(who: Actor, code: string, command: LoadCommand) {
    tick(15 + Math.floor(Math.random() * 60));
    const { version } = await db.load.findUniqueOrThrow({
      where: { code },
      select: { version: true },
    });
    return executeLoadCommand(deps, who, {
      clientActionId: randomUUID(),
      loadCode: code,
      expectedVersion: version,
      command,
    });
  }
  /** CC confirms (and Quality at 900) then forklift moves, `n` times. */
  async function advance(code: string, n: number) {
    for (let i = 0; i < n; i++) {
      const load = await db.load.findUniqueOrThrow({
        where: { code },
        include: { currentStep: true },
      });
      await run(i % 2 ? cc2 : cc, code, { type: "CONFIRM_CYCLE" });
      if (load.currentStep?.requiresQualitySeal) await run(qa, code, { type: "SEAL_QUALITY" });
      await run(fork, code, { type: "MOVE" });
    }
  }

  const done = await create("AL-4471-A", "SO-240101", 180); // warehouse
  await advance(done, 6);
  await run(wh, done, { type: "ENTER_WAREHOUSE" });

  const noQuality = await create("AL-7710-D", "SO-240102", 400); // warehouse without 900
  await advance(noQuality, 3);
  await run(wh, noQuality, { type: "ENTER_WAREHOUSE" });

  const awaitingWh = await create("AL-5520-B", "SO-240103", 240); // pre-warehouse, awaiting entry
  await advance(awaitingWh, 4);

  const heldPre = await create("AL-5520-B", "SO-240103", 210); // pre-warehouse, HOLD by Quality
  await advance(heldPre, 4);
  await run(qa, heldPre, {
    type: "PLACE_HOLD",
    reason: "Etiqueta dañada / piezas sin identificar",
  });

  const atQuality = await create("AL-4471-A", "SO-240104", 150); // at 900, CC done, waiting Quality
  await advance(atQuality, 5);
  await run(cc, atQuality, { type: "CONFIRM_CYCLE" });

  const onHold = await create("AL-3308-C", "SO-240105", 120); // HOLD by Quality at 325B
  await advance(onHold, 2);
  await run(qa, onHold, {
    type: "PLACE_HOLD",
    reason: "Porosidad visible",
    comment: "Revisar muestra con laboratorio",
  });

  const lossy = await create("AL-3308-C", "SO-240105", 200); // decrease recorded, in process
  await advance(lossy, 1);
  await run(cc2, lossy, { type: "CHANGE_QUANTITY", newQuantity: 188, reason: "Piezas golpeadas" });
  await run(cc2, lossy, { type: "CONFIRM_CYCLE" });
  await run(fork, lossy, { type: "MOVE" });

  const blocked = await create("AL-9902-E", "SO-240106", 90); // pending increase → BLOCKED
  await advance(blocked, 2);
  await run(cc, blocked, {
    type: "CHANGE_QUANTITY",
    newQuantity: 96,
    reason: "Sobran piezas en la caja",
  });

  const depleted = await create("AL-9902-E", "SO-240106", 12); // DEPLETED
  await run(cc, depleted, {
    type: "CHANGE_QUANTITY",
    newQuantity: 0,
    reason: "Colada fallida, todo a chatarra",
  });

  const waitingMove = await create("AL-4471-A", "SO-240107", 160); // step done, waiting forklift
  await advance(waitingMove, 1);
  await run(cc, waitingMove, { type: "CONFIRM_CYCLE" });

  await create("AL-5520-B", "SO-240107", 300); // just created at 100 (same SO, different PN → recorded)
  await create("AL-3308-C", "SO-240108", 140); // just created at 100

  // ── phase 5 scenarios (appended so earlier load numbers stay stable) ──
  const v = async (code: string) => (await db.load.findUniqueOrThrow({ where: { code } })).version;

  // Link: two boxes of the same PN at the same step; A goes entirely into B (B → -m1).
  const linkA = await create("AL-4471-A", "SO-240109", 120);
  const linkB = await create("AL-4471-A", "SO-240109", 90);
  tick(20);
  await linkLoadsUseCase(deps, fork, {
    clientActionId: randomUUID(),
    sourceCode: linkA,
    sourceVersion: await v(linkA),
    targetCode: linkB,
    targetVersion: await v(linkB),
    quantity: 120,
  });

  // Partial rework: 30 pieces split into a child LOAD-…-R1 that goes back to 200 (position 2).
  const reworkParent = await create("AL-5520-B", "SO-240110", 200);
  await advance(reworkParent, 2);
  tick(30);
  await reworkUseCase(deps, qa, {
    clientActionId: randomUUID(),
    loadCode: reworkParent,
    expectedVersion: await v(reworkParent),
    quantity: 30,
    reason: "Rebaba en cara de sello",
    returnToPosition: 2,
  });

  // Partial shipment of the warehouse load, then a partial customer return (pending disposition).
  tick(60);
  const shp = await createShipmentUseCase(deps, wh, {
    clientActionId: randomUUID(),
    customer: "Cliente Demo SA",
  });
  const item = await addShipmentItemUseCase(deps, wh, {
    clientActionId: randomUUID(),
    shipmentId: shp.shipmentId,
    loadCode: done,
    quantity: 100,
  });
  tick(30);
  await confirmShipmentUseCase(deps, wh, {
    clientActionId: randomUUID(),
    shipmentId: shp.shipmentId,
    expectedItems: [{ itemId: item.itemId, quantity: 100 }],
  });
  tick(24 * 60);
  await registerReturnUseCase(deps, qa, {
    clientActionId: randomUUID(),
    shipmentItemId: item.itemId,
    quantity: 20,
    reason: "RMA",
    notes: "Cliente reporta porosidad en 20 piezas",
  });

  // Two fresh boxes of the same PN at 100, ready to be linked on the floor.
  await create("AL-9902-E", "SO-240111", 60);
  await create("AL-9902-E", "SO-240111", 45);

  // Demo monthly inventory campaign in preparation. Functions are temporary per location and
  // independent of the global role (e.g. a forklift driver counts, Quality audits).
  const campaign = await db.inventoryCampaign.create({
    data: { name: "Inventario Septiembre 2026", createdById: admin.userId, notes: "Demo (MOCK)" },
  });
  const plan: [string, Actor, Actor, Actor][] = [
    ["DC01", fork, qa, admin],
    ["AD20", wh, qa, admin],
  ];
  for (const [code, counter, auditor, validator] of plan) {
    const loc = await db.inventoryLocation.findUniqueOrThrow({ where: { code } });
    const cl = await db.inventoryCampaignLocation.create({
      data: { campaignId: campaign.id, locationId: loc.id },
    });
    for (const [who, fn] of [
      [counter, "COUNTER"],
      [auditor, "AUDITOR"],
      [validator, "VALIDATOR"],
    ] as const) {
      await db.inventoryAssignment.create({
        data: {
          campaignId: campaign.id,
          campaignLocationId: cl.id,
          userId: who.userId,
          function: fn,
          assignedById: admin.userId,
        },
      });
    }
  }

  // Reason catalog (BR-39), MOCK examples. Created last on purpose: the history above keeps
  // free-text reasons (as a plant migrating to the catalog would), new captures use the list.
  const catalog: [string, string, string][] = [
    ["HOLD", "POROSIDAD", "Porosidad visible"],
    ["HOLD", "DIMENSIONAL", "Fuera de dimensión"],
    ["HOLD", "IDENTIFICACION", "Piezas sin identificar"],
    ["REWORK", "REBABA", "Rebaba"],
    ["REWORK", "GOLPE", "Golpe o rayón"],
    ["LOSS", "GOLPEADAS", "Piezas golpeadas"],
    ["LOSS", "FALTANTE", "Faltante en conteo"],
    ["SCRAP", "POROSIDAD", "Porosidad"],
    ["SCRAP", "COLADA", "Colada fallida"],
  ];
  await db.reason.createMany({
    data: catalog.map(([category, code, label], i) => ({
      category: category as "HOLD" | "REWORK" | "LOSS" | "SCRAP",
      code,
      label,
      sortOrder: i,
    })),
  });

  const summary = await db.load.findMany({
    orderBy: { code: "asc" },
    select: {
      code: true,
      quantity: true,
      workflowState: true,
      qualityState: true,
      inventoryState: true,
    },
  });
  console.table(summary);
  console.log(
    `Seed OK (MOCK). Users: admin, cc1, cc2, calidad1, monta1, almacen1 · password: ${PASSWORD}`,
  );
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => db.$disconnect());
