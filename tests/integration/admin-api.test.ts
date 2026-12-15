import { createHash } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { runAdminConfigCommand, type AdminApiRequest } from "@/application/configuration/admin-api";
import { COMMANDS } from "@/application/configuration/commands";
import { id, resetDb, seedBasics, testDb, type Fixture } from "./helpers";

// OLY-019: OLYMPUS operates Atlas configuration through POST /api/v1/admin/config/{command}.
const db = testDb();
const TOKEN = "test-olympus-service-token";
const SHA = createHash("sha256").update(TOKEN).digest("hex");
const OLYMPUS = { userId: "oly-user-1", username: "dueno", requestId: "req-123" };

let fx: Fixture;
let superadminId: string;

beforeEach(async () => {
  await resetDb(db);
  fx = await seedBasics(db);
  superadminId = (
    await db.user.create({
      data: { username: "sa", displayName: "Super", passwordHash: "x", role: "SUPERADMIN" },
    })
  ).id;
});
afterAll(() => db.$disconnect());

const call = (command: string, input: object, over: Partial<AdminApiRequest> = {}) =>
  runAdminConfigCommand(
    { db },
    {
      command,
      authorization: `Bearer ${TOKEN}`,
      actorId: superadminId,
      body: { input, olympus: OLYMPUS },
      tokenSha256: SHA,
      ...over,
    },
  );
const reasonInput = () => ({
  clientActionId: id(),
  category: "HOLD",
  code: "OLY1",
  label: "Desde OLYMPUS",
});
const reasons = () => db.reason.count({ where: { code: "OLY1" } });

describe("OLYMPUS admin API", () => {
  it("exposes exactly the configuration commands, adapters included", () => {
    expect(Object.keys(COMMANDS).sort()).toEqual(
      [
        "createProduct",
        "updateProduct",
        "setProductActive",
        "schedulePrice",
        "cancelPrice",
        "correctPrice",
        "publishRoute",
        "createProcess",
        "updateProcess",
        "setProcessActive",
        "setTarget",
        "createUser",
        "updateUserName",
        "changeUserRole",
        "setUserActive",
        "resetUserPassword",
        "createReason",
        "updateReason",
        "setReasonActive",
        "scheduleShiftVersion",
        "cancelShiftVersion",
        "setPrintingConfig",
      ].sort(),
    );
  });

  it("401 without token, with a wrong token, or with the hash unset — and changes nothing", async () => {
    for (const over of [
      { authorization: null },
      { authorization: "Bearer otro-token" },
      { authorization: TOKEN }, // no "Bearer"
      { tokenSha256: undefined },
      { tokenSha256: "" },
    ]) {
      const res = await call("createReason", reasonInput(), over);
      expect(res.status).toBe(401);
      expect(res.body).toEqual({
        ok: false,
        error: { code: "UNAUTHENTICATED", message: "No autorizado." },
      });
    }
    // Unknown command without a token is also 401 (no command listing to outsiders).
    expect((await call("nope", {}, { authorization: null })).status).toBe(401);
    expect(await reasons()).toBe(0);
  });

  it("403 when the Atlas actor does not exist, is malformed or inactive", async () => {
    await db.user.update({ where: { id: fx.users.wh.userId }, data: { active: false } });
    for (const actorId of [null, "no-es-uuid", id(), fx.users.wh.userId]) {
      const res = await call("createReason", reasonInput(), { actorId });
      expect(res.status).toBe(403);
      expect(res.body.ok).toBe(false);
    }
    expect(await reasons()).toBe(0);
  });

  it("403 FORBIDDEN for an actor without config.manage (CYCLE_COUNTER) — nothing changes", async () => {
    const res = await call("createReason", reasonInput(), { actorId: fx.users.cc.userId });
    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({ ok: false, error: { code: "FORBIDDEN" } });
    expect(await reasons()).toBe(0);
    expect(await db.auditLog.count({ where: { action: "CREATE_REASON" } })).toBe(0);
  });

  it("SUPERADMIN: createReason and setProductActive apply and audit metadata.olympus", async () => {
    const created = await call("createReason", reasonInput());
    expect(created.status).toBe(200);
    expect(created.body).toMatchObject({ ok: true, data: { reasonId: expect.any(String) } });
    expect(await reasons()).toBe(1);

    const product = await db.product.findUniqueOrThrow({ where: { partNumber: "PN-2002" } });
    const off = await call("setProductActive", {
      clientActionId: id(),
      productId: product.id,
      active: false,
      reason: "Descontinuado (OLYMPUS)",
    });
    expect(off.status).toBe(200);
    expect((await db.product.findUniqueOrThrow({ where: { id: product.id } })).active).toBe(false);

    for (const action of ["CREATE_REASON", "DEACTIVATE_PRODUCT"]) {
      const log = await db.auditLog.findFirstOrThrow({ where: { action } });
      expect(log.actorId).toBe(superadminId);
      expect(log.metadata).toMatchObject({ role: "SUPERADMIN", olympus: OLYMPUS });
    }
  });

  it("adapters work too: publishRoute (text) audits metadata.olympus", async () => {
    const res = await call("publishRoute", {
      clientActionId: id(),
      partNumber: "PN-2002",
      routeText: "100\n200\n900",
    });
    expect(res.status).toBe(200);
    const log = await db.auditLog.findFirstOrThrow({
      where: { action: "PUBLISH_ROUTE", actorId: superadminId },
    });
    expect(log.metadata).toMatchObject({ partNumber: "PN-2002", olympus: OLYMPUS });
  });

  it("repeating the same clientActionId does not duplicate anything", async () => {
    const input = reasonInput();
    const a = await call("createReason", input);
    const b = await call("createReason", input);
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    expect(b.body).toEqual(a.body);
    expect(await reasons()).toBe(1);
    expect(await db.auditLog.count({ where: { action: "CREATE_REASON" } })).toBe(1);
  });

  it("404 for an unknown command (prototype keys included)", async () => {
    for (const command of ["borrarTodo", "toString", "__proto__", "constructor"]) {
      const res = await call(command, reasonInput());
      expect(res.status).toBe(404);
      expect(res.body).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
    }
  });

  it("maps errors: bad body 400, business INVALID_INPUT 400, NOT_FOUND 404, state conflict 409", async () => {
    const noBody = await runAdminConfigCommand(
      { db },
      {
        command: "createReason",
        authorization: `Bearer ${TOKEN}`,
        actorId: superadminId,
        body: null,
        tokenSha256: SHA,
      },
    );
    expect(noBody.status).toBe(400);
    expect(
      (await call("createReason", { category: "HOLD", code: "X", label: "sin id" })).status,
    ).toBe(400);
    expect((await call("createReason", { ...reasonInput(), label: "" })).status).toBe(400);

    const missing = await call("setProductActive", {
      clientActionId: id(),
      productId: id(),
      active: false,
      reason: "no existe",
    });
    expect(missing).toMatchObject({ status: 404, body: { error: { code: "NOT_FOUND" } } });

    const product = await db.product.findUniqueOrThrow({ where: { partNumber: "PN-2002" } });
    const already = await call("setProductActive", {
      clientActionId: id(),
      productId: product.id,
      active: true,
      reason: "ya activo",
    });
    expect(already).toMatchObject({ status: 409, body: { error: { code: "INVALID_STATE" } } });
  });
});
