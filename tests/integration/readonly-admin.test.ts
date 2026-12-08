import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createProduct } from "@/application/configuration/products";
import { createLoadUseCase } from "@/application/create-load";
import {
  addCampaignLocation,
  advanceCampaign,
  assignUser,
  captureCount,
  createCampaign,
  getReconciliation,
  upsertLocation,
} from "@/application/inventory";
import { executeLoadCommand } from "@/application/load-commands";
import { correctPartNumberUseCase, reworkUseCase } from "@/application/load-operations";
import { getLoadDetail } from "@/application/queries/admin";
import { createShipmentUseCase } from "@/application/shipments";
import { DomainError } from "@/domain/errors";
import type { Actor } from "@/domain/load/snapshot";
import { id, resetDb, seedBasics, testDb, type Fixture } from "./helpers";

/** ADMIN_READONLY (docs/DESIGN.md §13): sees administration, every write is refused by the server. */
const db = testDb();
const deps = { db };
let fx: Fixture;
let viewer: Actor;

beforeEach(async () => {
  await resetDb(db);
  fx = await seedBasics(db);
  const u = await db.user.create({
    data: {
      username: "consulta",
      displayName: "Consulta",
      passwordHash: "x",
      role: "ADMIN_READONLY",
    },
  });
  viewer = { userId: u.id, role: "ADMIN_READONLY", displayName: "Consulta" };
});
afterAll(() => db.$disconnect());

async function forbidden(p: Promise<unknown>) {
  const e = await p.then(
    () => null,
    (x) => x,
  );
  expect(e).toBeInstanceOf(DomainError);
  expect((e as DomainError).code).toBe("FORBIDDEN");
}

describe("read-only administrator", () => {
  it("can read a load but every action on it is refused, and nothing is written", async () => {
    const { code } = await createLoadUseCase(deps, fx.users.cc, {
      clientActionId: id(),
      partNumber: fx.partNumber,
      shopOrderNumber: "SO-1",
      quantity: 100,
    });
    expect((await getLoadDetail(db, code))?.code).toBe(code);
    const audits = await db.auditLog.count();
    const base = { loadCode: code, expectedVersion: 1 };
    for (const command of [
      { type: "PLACE_HOLD", reason: "x" },
      { type: "RECORD_SCRAP", quantity: 1, reason: "x" },
      { type: "CHANGE_QUANTITY", newQuantity: 90, reason: "x" },
      { type: "RECORD_TICKET_PRINT", copies: 1, format: "100x150" },
    ] as const) {
      await forbidden(executeLoadCommand(deps, viewer, { ...base, clientActionId: id(), command }));
    }
    await forbidden(
      reworkUseCase(deps, viewer, {
        ...base,
        clientActionId: id(),
        quantity: 10,
        reason: "x",
        returnToPosition: 1,
      }),
    );
    await forbidden(
      correctPartNumberUseCase(deps, viewer, {
        ...base,
        clientActionId: id(),
        partNumber: "PN-2002",
        reason: "x",
      }),
    );
    await forbidden(
      createLoadUseCase(deps, viewer, {
        clientActionId: id(),
        partNumber: fx.partNumber,
        shopOrderNumber: "SO-2",
        quantity: 5,
      }),
    );
    await forbidden(createShipmentUseCase(deps, viewer, { clientActionId: id() }));
    await forbidden(
      createProduct(deps, viewer, { clientActionId: id(), partNumber: "X-1", unitPrice: "1" }),
    );
    expect(await db.auditLog.count()).toBe(audits);
    expect((await db.load.findUniqueOrThrow({ where: { code } })).version).toBe(1);
  });

  it("physical inventory: sees the global reconciliation, never manages, counts or resolves", async () => {
    const loc = await upsertLocation(deps, fx.users.admin, {
      code: "AD20",
      name: "ALMACÉN FG",
      inventoryStates: ["WAREHOUSE"],
    });
    await forbidden(createCampaign(deps, viewer, { clientActionId: id(), name: "X" }));
    const { campaignId } = await createCampaign(deps, fx.users.admin, {
      clientActionId: id(),
      name: "Octubre",
    });
    const { campaignLocationId } = await addCampaignLocation(deps, fx.users.admin, {
      campaignId,
      locationId: loc.id,
    });
    // It cannot be given an inventory function…
    await expect(
      assignUser(deps, fx.users.admin, {
        campaignLocationId,
        userId: viewer.userId,
        function: "COUNTER",
      }),
    ).rejects.toThrow(/solo lectura/);
    // …and even an assignment made before its role changed gives it nothing to do.
    await db.inventoryAssignment.create({
      data: {
        campaignId,
        campaignLocationId,
        userId: viewer.userId,
        function: "COUNTER",
        assignedById: fx.users.admin.userId,
      },
    });
    await assignUser(deps, fx.users.admin, {
      campaignLocationId,
      userId: fx.users.wh.userId,
      function: "COUNTER",
    });
    await advanceCampaign(deps, fx.users.admin, {
      clientActionId: id(),
      campaignId,
      to: "COUNTING",
    });
    await expect(
      captureCount(deps, viewer, {
        clientActionId: id(),
        campaignLocationId,
        code: "LOAD-000001",
        countedQty: 1,
      }),
    ).rejects.toBeInstanceOf(DomainError);
    expect(await db.inventoryCount.count()).toBe(0);
    await forbidden(
      advanceCampaign(deps, viewer, { clientActionId: id(), campaignId, to: "RECONCILING" }),
    );
    const view = await getReconciliation(db, viewer, campaignId, null);
    expect(view.campaign.name).toBe("Octubre");
    expect(view.access).toEqual({ canResolve: false, canValidate: false });
  });
});
