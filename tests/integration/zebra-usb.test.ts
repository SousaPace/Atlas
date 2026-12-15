import { afterAll, beforeEach, describe, expect, it } from "vitest";
import type { LabelPrinter } from "@/application/ports";
import { setPrintingConfig } from "@/application/configuration/settings";
import { createLoadUseCase } from "@/application/create-load";
import { printOnZebra } from "@/application/tickets";
import { DomainError } from "@/domain/errors";
import {
  directZebraLabel,
  getConfig,
  type PrintingConfig,
} from "@/infrastructure/config/system-config";
import { id, resetDb, seedBasics, testDb, type Fixture } from "./helpers";

const db = testDb();
let fx: Fixture;

beforeEach(async () => {
  await resetDb(db);
  fx = await seedBasics(db);
});
afterAll(() => db.$disconnect());

const USB = {
  mode: "WINDOWS_ZPL",
  host: null,
  queue: "ZDesigner ZT410-203dpi ZPL",
  port: 9100,
  dpi: 203,
  darkness: 0,
} as const;

async function newLoad() {
  return createLoadUseCase({ db }, fx.users.cc, {
    clientActionId: id(),
    partNumber: fx.partNumber,
    shopOrderNumber: "SO-USB",
    quantity: 40,
  });
}

function fakePrinter(fail = false) {
  const sent: { cfg: PrintingConfig; zpl: string }[] = [];
  const factory = (cfg: PrintingConfig): LabelPrinter => ({
    name: cfg.queue ?? "?",
    send: async (zpl) => {
      if (fail) throw new Error("NO_QUEUE");
      sent.push({ cfg, zpl });
    },
  });
  return { sent, factory };
}

describe("Zebra by USB (Windows queue)", () => {
  it("needs the queue name; saved values without queue still read", async () => {
    const err = await setPrintingConfig({ db }, fx.users.admin, {
      clientActionId: id(),
      value: { ...USB, queue: null },
    }).catch((e) => e);
    expect(err).toBeInstanceOf(DomainError);
    expect((err as DomainError).message).toMatch(/cola de Windows/);

    // A value saved before the USB mode existed (no "queue" key) is still valid.
    await db.systemConfig.create({
      data: {
        key: "printing",
        value: { mode: "NETWORK_ZPL", host: "10.0.0.5", port: 9100, dpi: 203, darkness: 0 },
      },
    });
    const old = await getConfig(db, "printing");
    expect(old).toMatchObject({ mode: "NETWORK_ZPL", host: "10.0.0.5", queue: null });
    expect(directZebraLabel(old)).toBe("10.0.0.5");
  });

  it("sends the ticket ZPL to the queue and records the print", async () => {
    await setPrintingConfig({ db }, fx.users.admin, { clientActionId: id(), value: USB });
    expect(directZebraLabel(await getConfig(db, "printing"))).toBe(
      "ZDesigner ZT410-203dpi ZPL (USB)",
    );
    const { code, version } = await newLoad();
    const p = fakePrinter();
    await printOnZebra({ db, printerFactory: p.factory }, fx.users.cc, {
      clientActionId: id(),
      loadCode: code,
      expectedVersion: version,
    });
    expect(p.sent).toHaveLength(1);
    expect(p.sent[0].cfg.queue).toBe(USB.queue);
    expect(p.sent[0].zpl).toContain("^XA");
    expect(p.sent[0].zpl).toContain(code);
    const ev = await db.loadEvent.findFirstOrThrow({
      where: { load: { code }, type: "TICKET_PRINTED" },
    });
    expect(ev.payload).toMatchObject({ format: "ZPL_203DPI", reprint: false });
  });

  it("if the queue fails nothing is recorded and the operator gets a clear message", async () => {
    await setPrintingConfig({ db }, fx.users.admin, { clientActionId: id(), value: USB });
    const { code, version } = await newLoad();
    const err = await printOnZebra({ db, printerFactory: fakePrinter(true).factory }, fx.users.cc, {
      clientActionId: id(),
      loadCode: code,
      expectedVersion: version,
    }).catch((e) => e);
    expect((err as DomainError).message).toMatch(/No se pudo enviar a la impresora/);
    expect(await db.loadEvent.count({ where: { load: { code }, type: "TICKET_PRINTED" } })).toBe(0);
  });

  it("a stuck Windows queue is reported and nothing is recorded", async () => {
    await setPrintingConfig({ db }, fx.users.admin, { clientActionId: id(), value: USB });
    const { code, version } = await newLoad();
    const stuck = (): LabelPrinter => ({
      name: USB.queue,
      send: async () => {
        throw new Error(`Windows queue "${USB.queue}": QUEUE_STUCK 2026-12-14 12:54`);
      },
    });
    const err = await printOnZebra({ db, printerFactory: stuck }, fx.users.cc, {
      clientActionId: id(),
      loadCode: code,
      expectedVersion: version,
    }).catch((e) => e);
    expect((err as DomainError).message).toMatch(
      /cola de impresión .* detenida.*2026-12-14 12:54/,
    );
    expect(await db.loadEvent.count({ where: { load: { code }, type: "TICKET_PRINTED" } })).toBe(0);
  });
});
