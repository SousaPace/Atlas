import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createLoadUseCase } from "@/application/create-load";
import { executeLoadCommand } from "@/application/load-commands";
import { id, resetDb, seedBasics, testDb, type Fixture } from "./helpers";

/**
 * The database defends business rules even if application code is bypassed
 * (manual SQL, a buggy future feature, a script).
 */
const db = testDb();
let fx: Fixture;
let loadId: string;
let code: string;

beforeEach(async () => {
  await resetDb(db);
  fx = await seedBasics(db);
  const created = await createLoadUseCase({ db }, fx.users.cc, {
    clientActionId: id(),
    partNumber: fx.partNumber,
    shopOrderNumber: "SO-1",
    quantity: 100,
  });
  loadId = created.loadId;
  code = created.code;
});
afterAll(() => db.$disconnect());

const firstStep = () => db.loadRouteStep.findFirstOrThrow({ where: { loadId, position: 1 } });

describe("append-only history", () => {
  it("events cannot be updated or deleted", async () => {
    await expect(db.$executeRawUnsafe(`UPDATE load_event SET type = 'X'`)).rejects.toThrow(
      /IMMUTABLE_ROW/,
    );
    await expect(db.$executeRawUnsafe(`DELETE FROM load_event`)).rejects.toThrow(/IMMUTABLE_ROW/);
  });

  it("audit log cannot be updated or deleted", async () => {
    await expect(db.$executeRawUnsafe(`UPDATE audit_log SET action = 'X'`)).rejects.toThrow(
      /IMMUTABLE_ROW/,
    );
    await expect(db.$executeRawUnsafe(`DELETE FROM audit_log`)).rejects.toThrow(/IMMUTABLE_ROW/);
  });

  it("loads and route steps cannot be deleted", async () => {
    await expect(db.$executeRawUnsafe(`DELETE FROM load_route_step`)).rejects.toThrow(
      /IMMUTABLE_ROW/,
    );
    await expect(db.$executeRawUnsafe(`DELETE FROM load`)).rejects.toThrow(/IMMUTABLE_ROW/);
  });

  it("frozen step identity cannot be modified", async () => {
    await expect(
      db.$executeRawUnsafe(
        `UPDATE load_route_step SET requires_quality_seal = true WHERE position = 1`,
      ),
    ).rejects.toThrow(/frozen route step/);
  });

  it("hold cannot be deleted, edited, or released twice", async () => {
    await executeLoadCommand({ db }, fx.users.admin, {
      clientActionId: id(),
      loadCode: code,
      expectedVersion: 1,
      command: { type: "PLACE_HOLD", reason: "Porosidad" },
    });
    await expect(db.$executeRawUnsafe(`DELETE FROM hold`)).rejects.toThrow(/IMMUTABLE_ROW/);
    await expect(db.$executeRawUnsafe(`UPDATE hold SET reason = 'otro'`)).rejects.toThrow(
      /IMMUTABLE_ROW/,
    );
    await db.$executeRawUnsafe(
      `UPDATE hold SET released_at = now(), released_by_id = '${fx.users.admin.userId}', release_comment = 'ok'`,
    );
    await expect(db.$executeRawUnsafe(`UPDATE hold SET release_comment = 'again'`)).rejects.toThrow(
      /already released/,
    );
  });
});

describe("seal rules in the database", () => {
  async function insertSeal(type: "CYCLE" | "QUALITY", stepId: string) {
    const ev = await db.loadEvent.create({
      data: {
        loadId,
        loadVersion: 99 + Math.floor(Math.random() * 1e6),
        type: `RAW_${type}`,
        actorId: fx.users.cc.userId,
        payload: {},
      },
    });
    return db.seal.create({
      data: {
        loadId,
        routeStepId: stepId,
        type,
        userId: fx.users.cc.userId,
        quantity: 1,
        eventId: ev.id,
      },
    });
  }

  it("duplicate seal (load + step + type) is impossible", async () => {
    const st = await firstStep();
    await insertSeal("CYCLE", st.id);
    await expect(insertSeal("CYCLE", st.id)).rejects.toThrow();
    expect(await db.seal.count()).toBe(1);
  });

  it("QUALITY seal on a step that does not require it is rejected", async () => {
    const st = await firstStep();
    await insertSeal("CYCLE", st.id);
    await expect(insertSeal("QUALITY", st.id)).rejects.toThrow(/does not require a QUALITY seal/);
  });

  it("BR-55: no new step requires Quality, so a QUALITY seal is rejected even at 900", async () => {
    const st900 = await db.loadRouteStep.findFirstOrThrow({
      where: { loadId, processCodeSnapshot: "900" },
    });
    expect(st900.requiresQualitySeal).toBe(false);
    await expect(insertSeal("QUALITY", st900.id)).rejects.toThrow(
      /does not require a QUALITY seal/,
    );
  });

  it("a step cannot be completed without its seals", async () => {
    await expect(
      db.$executeRawUnsafe(`UPDATE load_route_step SET status = 'COMPLETED' WHERE position = 1`),
    ).rejects.toThrow(/without CYCLE seal/);
    const st900 = await db.loadRouteStep.findFirstOrThrow({
      where: { loadId, processCodeSnapshot: "900" },
    });
    await insertSeal("CYCLE", st900.id);
    // BR-55: the CC seal alone completes it (Quality left the process).
    await expect(
      db.$executeRawUnsafe(
        `UPDATE load_route_step SET status = 'COMPLETED' WHERE id = '${st900.id}'`,
      ),
    ).resolves.toBe(1);
  });

  it("seals themselves are immutable", async () => {
    const st = await firstStep();
    await insertSeal("CYCLE", st.id);
    await expect(db.$executeRawUnsafe(`UPDATE seal SET quantity = 5`)).rejects.toThrow(
      /IMMUTABLE_ROW/,
    );
  });
});

describe("checks", () => {
  it("quantity cannot go negative", async () => {
    await expect(db.$executeRawUnsafe(`UPDATE load SET quantity = -1`)).rejects.toThrow(
      /load_quantity_nonneg/,
    );
  });

  it("only one current route version per product", async () => {
    const p = await db.product.findFirstOrThrow();
    await expect(
      db.productRouteVersion.create({ data: { productId: p.id, version: 99, isCurrent: true } }),
    ).rejects.toThrow();
  });
});
