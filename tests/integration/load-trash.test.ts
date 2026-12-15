import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createLoadUseCase } from "@/application/create-load";
import { executeLoadCommand } from "@/application/load-commands";
import {
  listTrash,
  purgeExpiredTrash,
  purgeLoadUseCase,
  restoreLoadUseCase,
  trashLoadUseCase,
} from "@/application/load-trash";
import { getDashboard, getInventory, searchLoads } from "@/application/queries/admin";
import { getLoadView } from "@/application/queries/load-view";
import { currentInventory } from "@/application/queries/stats/inventory";
import { resolveStatsScope } from "@/application/queries/stats/scope";
import { getUserStats } from "@/application/queries/stats/users";
import { DEFAULT_SHIFT_SCHEDULE } from "@/domain/shifts";
import { parseStatsFilters } from "@/domain/stats/filters";
import { DomainError } from "@/domain/errors";
import type { LoadCommand } from "@/domain/load/commands";
import type { Actor } from "@/domain/load/snapshot";
import { hashPassword } from "@/infrastructure/auth/password";
import { id, resetDb, seedBasics, testDb, type Fixture } from "./helpers";

const db = testDb();
const deps = { db };
let fx: Fixture;
const PASSWORD = "clave-admin-123";
const DAY = 24 * 60 * 60 * 1000;

beforeEach(async () => {
  await resetDb(db);
  fx = await seedBasics(db);
  await db.user.update({
    where: { id: fx.users.admin.userId },
    data: { passwordHash: await hashPassword(PASSWORD) },
  });
});
afterAll(() => db.$disconnect());

async function create(shopOrderNumber = "SO-7001") {
  const { code } = await createLoadUseCase(deps, fx.users.cc, {
    clientActionId: id(),
    partNumber: fx.partNumber,
    shopOrderNumber,
    quantity: 120,
  });
  return code;
}

async function version(code: string) {
  return (await db.load.findUniqueOrThrow({ where: { code } })).version;
}

async function exec(who: Actor, loadCode: string, command: LoadCommand) {
  return executeLoadCommand(deps, who, {
    clientActionId: id(),
    loadCode,
    command,
    expectedVersion: await version(loadCode),
  });
}

async function trash(code: string, opts: { who?: Actor; password?: string; at?: Date } = {}) {
  return trashLoadUseCase(
    opts.at ? { db, clock: () => opts.at! } : deps,
    opts.who ?? fx.users.admin,
    {
      clientActionId: id(),
      loadCode: code,
      expectedVersion: await version(code),
      reason: "Creada por error",
      password: opts.password ?? PASSWORD,
    },
  );
}

async function errorOf(p: Promise<unknown>): Promise<DomainError> {
  const err = await p.then(
    () => null,
    (e) => e,
  );
  expect(err).toBeInstanceOf(DomainError);
  return err as DomainError;
}

describe("BR-45 load trash", () => {
  it("a fresh load (ticket printed) goes to the trash with the password and disappears from lists", async () => {
    const code = await create();
    await exec(fx.users.cc, code, { type: "RECORD_TICKET_PRINT", copies: 1, format: "100x150" });
    const today = new Date().toISOString().slice(0, 10);
    const sc = await resolveStatsScope(
      db,
      parseStatsFilters({ desde: today, hasta: today }, today),
      DEFAULT_SHIFT_SCHEDULE,
    );
    // Control: before the trash it counts.
    expect((await currentInventory(db, sc)).totals.loads).toBe(1);
    expect(JSON.stringify(await getUserStats(db, sc))).toMatch(/"created":1/);
    const res = await trash(code);
    expect(new Date(res.purgeAt).getTime()).toBeGreaterThan(Date.now() + 6.9 * DAY);

    const row = await db.load.findUniqueOrThrow({ where: { code } });
    expect(row.trashedAt).not.toBeNull();
    expect(row.trashedById).toBe(fx.users.admin.userId);
    expect(row.trashReason).toBe("Creada por error");

    expect((await getInventory(db, {})).rows.map((r) => r.code)).not.toContain(code);
    expect((await getInventory(db, { includeClosed: true })).rows.map((r) => r.code)).not.toContain(
      code,
    );
    const search = await searchLoads(db, code);
    expect(search.exact).toBeNull();
    expect(search.rows).toHaveLength(0);
    const dash = await getDashboard(db);
    expect(dash.stages[0].loads).toBe(0);
    expect(dash.recent.map((a) => a.loadCode)).not.toContain(code);

    // Statistics: not in inventory, not in anyone's activity.
    expect((await currentInventory(db, sc)).totals.loads).toBe(0);
    expect(JSON.stringify(await getUserStats(db, sc))).not.toMatch(/"created":[1-9]/);

    const trashList = await listTrash(db);
    expect(trashList.map((r) => r.code)).toEqual([code]);

    // Its own page (scan) says it is in the trash and offers nothing but restore.
    const view = await getLoadView(db, code, fx.users.cc);
    expect(view?.status).toBe("TRASHED");
    expect(view?.requirement.kind).toBe("TRASHED");
    expect(view?.available).toEqual([]);
    expect(view?.canPrintTicket).toBe(false);
    const adminView = await getLoadView(db, code, fx.users.admin);
    expect(adminView?.available).toEqual(["RESTORE_LOAD"]);
  });

  it("refuses operating a load in the trash, and the database refuses its events too", async () => {
    const code = await create();
    await trash(code);
    const err = await errorOf(exec(fx.users.cc, code, { type: "CONFIRM_CYCLE" }));
    expect(err.code).toBe("LOAD_TRASHED");
    const load = await db.load.findUniqueOrThrow({ where: { code } });
    await expect(
      db.loadEvent.create({
        data: {
          loadId: load.id,
          loadVersion: 99,
          type: "CYCLE_SEALED",
          actorId: fx.users.cc.userId,
          payload: {},
        },
      }),
    ).rejects.toThrow(/TRASH_RULE/);
  });

  it("wrong password is refused and audited; the brake stops after 5 failures", async () => {
    const code = await create();
    for (let i = 0; i < 5; i++) {
      const err = await errorOf(trash(code, { password: "mala" }));
      expect(err.message).toBe("Contraseña incorrecta.");
    }
    const blocked = await errorOf(trash(code)); // even the right one, while braked
    expect(blocked.message).toMatch(/Demasiados intentos/);
    expect(
      await db.auditLog.count({
        where: { action: "TRASH_PASSWORD_FAILED", entityId: fx.users.admin.userId },
      }),
    ).toBe(5);
    expect((await db.load.findUniqueOrThrow({ where: { code } })).trashedAt).toBeNull();
  });

  it("only ADMIN/SUPERADMIN; only loads without activity", async () => {
    const code = await create();
    expect((await errorOf(trash(code, { who: fx.users.cc }))).code).toBe("FORBIDDEN");
    await exec(fx.users.cc, code, { type: "CONFIRM_CYCLE" });
    const err = await errorOf(trash(code));
    expect(err.code).toBe("INVALID_STATE");
    expect(err.message).toMatch(/ya tiene actividad/);
  });

  it("restore brings it back, operable, with both events in its history", async () => {
    const code = await create();
    await trash(code);
    await restoreLoadUseCase(deps, fx.users.admin, {
      clientActionId: id(),
      loadCode: code,
      expectedVersion: await version(code),
      comment: "Sí era buena",
    });
    expect((await getInventory(db, {})).rows.map((r) => r.code)).toContain(code);
    await exec(fx.users.cc, code, { type: "CONFIRM_CYCLE" });
    const types = (
      await db.loadEvent.findMany({ where: { load: { code } }, orderBy: { id: "asc" } })
    ).map((e) => e.type);
    expect(types.slice(0, 4)).toEqual([
      "LOAD_CREATED",
      "LOAD_TRASHED",
      "LOAD_RESTORED",
      "CYCLE_SEALED",
    ]);
    expect(await listTrash(db)).toHaveLength(0);
  });

  it("'Eliminar ya' (password) deletes it for good; one audit line stays; the code is not reused", async () => {
    const code = await create();
    await exec(fx.users.cc, code, { type: "RECORD_TICKET_PRINT", copies: 1, format: "100x150" });
    const loadId = (await db.load.findUniqueOrThrow({ where: { code } })).id;
    await trash(code);
    const wrong = await errorOf(
      purgeLoadUseCase(deps, fx.users.admin, {
        clientActionId: id(),
        loadCode: code,
        password: "x",
      }),
    );
    expect(wrong.message).toBe("Contraseña incorrecta.");
    await purgeLoadUseCase(deps, fx.users.admin, {
      clientActionId: id(),
      loadCode: code,
      password: PASSWORD,
    });
    expect(await db.load.count({ where: { id: loadId } })).toBe(0);
    expect(await db.loadEvent.count({ where: { loadId } })).toBe(0);
    expect(await db.loadRouteStep.count({ where: { loadId } })).toBe(0);
    const audit = await db.auditLog.findMany({
      where: { action: "LOAD_PURGED", entityId: loadId },
    });
    expect(audit).toHaveLength(1);
    expect(audit[0].actorId).toBe(fx.users.admin.userId);
    expect(audit[0].before).toMatchObject({ code, partNumber: "PN-1001", quantity: 120 });
    expect(audit[0].metadata).toMatchObject({ mode: "MANUAL" });
    expect(await create("SO-7002")).not.toBe(code);
  });

  it("a load not in the trash cannot be purged (use case and database)", async () => {
    const code = await create();
    const err = await errorOf(
      purgeLoadUseCase(deps, fx.users.admin, {
        clientActionId: id(),
        loadCode: code,
        password: PASSWORD,
      }),
    );
    expect(err.code).toBe("INVALID_STATE");
    const load = await db.load.findUniqueOrThrow({ where: { code } });
    await expect(db.load.delete({ where: { id: load.id } })).rejects.toThrow(/IMMUTABLE_ROW/);
    await expect(
      db.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT set_config('atlas.purge_load_id', ${load.id}, true)`;
        await tx.loadEvent.deleteMany({ where: { loadId: load.id } });
      }),
    ).rejects.toThrow(/TRASH_RULE/);
  });

  it("the database refuses purging a trashed load whose events show activity", async () => {
    const code = await create();
    await trash(code);
    const load = await db.load.findUniqueOrThrow({ where: { code } });
    // Simulates activity that slipped in (the guard is the last line of defence).
    await db.$executeRaw`ALTER TABLE load_event DISABLE TRIGGER load_event_trash_guard`;
    try {
      await db.loadEvent.create({
        data: {
          loadId: load.id,
          loadVersion: 50,
          type: "PROCESS_MOVED",
          actorId: fx.users.fork.userId,
          payload: {},
        },
      });
    } finally {
      await db.$executeRaw`ALTER TABLE load_event ENABLE TRIGGER load_event_trash_guard`;
    }
    await expect(
      purgeLoadUseCase(deps, fx.users.admin, {
        clientActionId: id(),
        loadCode: code,
        password: PASSWORD,
      }),
    ).rejects.toThrow(/TRASH_RULE/);
    expect(await db.load.count({ where: { code } })).toBe(1);
  });

  it("purges by itself after 7 days, not before", async () => {
    const t0 = new Date();
    const code = await create();
    await trash(code, { at: t0 });
    expect(await purgeExpiredTrash({ db, clock: () => new Date(t0.getTime() + 6 * DAY) })).toEqual(
      [],
    );
    expect(await db.load.count({ where: { code } })).toBe(1);
    expect(
      await purgeExpiredTrash({ db, clock: () => new Date(t0.getTime() + 7 * DAY + 1000) }),
    ).toEqual([code]);
    expect(await db.load.count({ where: { code } })).toBe(0);
    const audit = await db.auditLog.findFirstOrThrow({ where: { action: "LOAD_PURGED" } });
    expect(audit.actorId).toBeNull();
    expect(audit.metadata).toMatchObject({ mode: "AUTOMATIC", code });
  });
});
