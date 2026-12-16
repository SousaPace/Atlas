import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createLoadUseCase } from "@/application/create-load";
import { executeLoadCommand } from "@/application/load-commands";
import { getNews, markNewsRead, unreadNewsCount } from "@/application/queries/news";
import type { LoadCommand } from "@/domain/load/commands";
import type { Actor } from "@/domain/load/snapshot";
import { id, resetDb, seedBasics, testDb, type Fixture } from "./helpers";

const db = testDb();
const deps = { db };
let fx: Fixture;

beforeEach(async () => {
  await resetDb(db);
  fx = await seedBasics(db);
});
afterAll(() => db.$disconnect());

async function exec(who: Actor, code: string, command: LoadCommand) {
  const v = (await db.load.findUniqueOrThrow({ where: { code } })).version;
  return executeLoadCommand(deps, who, {
    clientActionId: id(),
    loadCode: code,
    command,
    expectedVersion: v,
  });
}

describe("BR-57 news (Noticias)", () => {
  it("errors, discrepancies and notices show up; marking them read clears the count", async () => {
    const { code } = await createLoadUseCase(deps, fx.users.cc, {
      clientActionId: id(),
      partNumber: fx.partNumber,
      shopOrderNumber: "SO-1",
      quantity: 100,
    });
    await exec(fx.users.cc, code, { type: "CHANGE_QUANTITY", newQuantity: 90, reason: "faltan" });
    await exec(fx.users.cc, code, { type: "PLACE_HOLD", reason: "Golpe" });
    await db.auditLog.create({
      data: {
        actorId: fx.users.fork.userId,
        action: "DOCK_WRONG_TRUCK",
        entityType: "shipment",
        entityId: "SHP-000001",
        metadata: { loadCode: code, shipmentNumber: "SHP-000001", dock: 2 },
      },
    });
    // Not news: an ordinary count confirmation.
    const now = new Date(Date.now() + 1000);
    const news = await getNews(db, now);
    expect(news.map((n) => [n.category, n.title])).toEqual([
      ["ERROR", "Caja en el camión equivocado"],
      ["ERROR", "Carga retenida (HOLD)"],
      ["DISCREPANCY", "Faltan piezas en el conteo"],
    ]);
    expect(news[0]).toMatchObject({ loadCode: code, by: "fork" });
    // Clicking a news item opens where it happened.
    expect(news[1].href).toBe(`/admin/cargas/${code}`);
    expect(news[0].href).toBe(`/admin/cargas/${code}`); // shipment SHP-000001 does not exist here
    expect(news[2].detail).toMatch(/100 → 90 pzs/);

    expect(await unreadNewsCount(db, fx.users.admin.userId, now)).toBe(3);
    await markNewsRead(db, fx.users.admin.userId, now);
    expect(await unreadNewsCount(db, fx.users.admin.userId, now)).toBe(0);
    // Each user keeps their own mark.
    expect(await unreadNewsCount(db, fx.users.wh.userId, now)).toBe(3);
  });
});
