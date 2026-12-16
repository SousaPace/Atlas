import ExcelJS from "exceljs";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { runCatalogImport, type ImportOptions } from "@/application/catalog-import/run";
import { readCatalogWorkbook } from "@/application/catalog-import/source";
import { createLoadUseCase } from "@/application/create-load";
import { publishProductRoute } from "@/application/product-routes";
import { id, resetDb, testDb } from "./helpers";

const db = testDb();
afterAll(() => db.$disconnect());
beforeEach(() => resetDb(db));

type Row = (string | number | null)[];
const HEAD = {
  parts: [
    "part_number",
    "steps",
    "first_process",
    "last_process",
    "unmapped_steps",
    "route_status",
  ],
  processes: [
    "process_no",
    "description",
    "department",
    "is_core_107",
    "core_source_occurrences",
    "route_usage_count",
    "mapping_source",
    "status",
  ],
  routes: [
    "part_number",
    "step_order",
    "routing_seq",
    "process_no",
    "description",
    "department",
    "is_core_107",
    "mapping_status",
  ],
  validation: ["issue_type", "key", "count", "detail"],
};

const PROCESSES: Row[] = [
  ["42CM000", null, null, "YES", 1, 3, "Unmapped", "REVIEW"],
  ["42SF000", "SAND/FILE", 120, "YES", 1, 2, "Sheet2 dept + Sheet3 description", "OK"],
  ["42RB115", "ROTOBLAST(WIRE MESH)", 100, "YES", 2, 1, "Sheet2 dept + Sheet3 description", "OK"],
  ["42SH000", "SHIP (FINISH)", 200, "YES", 1, 4, "Sheet2 dept + Sheet3 description", "OK"],
];
const step = (pn: string, order: number, seq: number, proc: string): Row => {
  const p = PROCESSES.find((x) => x[0] === proc)!;
  return [pn, order, seq, proc, p[1], p[2], p[3], p[7] === "OK" ? "OK" : "REVIEW"];
};
function source(routes: Row[]) {
  const pns = [...new Set(routes.map((r) => r[0] as string))];
  const parts: Row[] = pns.map((pn) => {
    const st = routes.filter((r) => r[0] === pn);
    const unm = st.filter((r) => r[7] !== "OK").length;
    return [pn, st.length, st[0][3], st.at(-1)![3], unm, unm ? "REVIEW" : "READY"];
  });
  return {
    parts,
    processes: PROCESSES,
    routes,
    validation: [
      ["UNMAPPED_PROCESS", "42CM000", 3, "Missing description and/or department."],
      ["DUPLICATE_CORE_SOURCE", "42RB115", 2, "Appears more than once."],
      [
        "SOURCE_DISCREPANCY",
        "AC126X01R0",
        1,
        "Sheet1 has 42LD000 at Rtgseq 325; Sheet4 has 42RB115.",
      ],
    ] as Row[],
  };
}
const BASE: Row[] = [
  step("AC126X01R0", 1, 75, "42CM000"),
  step("AC126X01R0", 2, 325, "42RB115"),
  step("AC126X01R0", 3, 900, "42SH000"),
  step("AC126X01R0", 4, 900, "42SH000"), // duplicated in the source: kept (B4)
  step("0387281", 1, 300, "42SF000"),
  step("0387281", 2, 900, "42SH000"),
];

async function workbook(data: ReturnType<typeof source>) {
  const wb = new ExcelJS.Workbook();
  wb.addWorksheet("README").addRow(["BD inicial"]);
  for (const [name, rows] of Object.entries(data) as [keyof typeof HEAD, Row[]][]) {
    const ws = wb.addWorksheet(name);
    ws.addRow(HEAD[name]);
    for (const r of rows) ws.addRow(r);
  }
  return readCatalogWorkbook(Buffer.from(await wb.xlsx.writeBuffer()));
}
const opts = (o: Partial<ImportOptions> = {}): ImportOptions => ({
  apply: false,
  dataMode: "REAL",
  runBy: "test",
  sourceFile: "fixture.xlsx",
  sha256: "abc",
  ...o,
});

describe("catalog importer", () => {
  it("dry-run reports the plan and data review without writing anything", async () => {
    const r = await runCatalogImport(db, await workbook(source(BASE)), opts());
    expect(r).toMatchObject({
      mode: "DRY_RUN",
      applied: false,
      refusal: null,
      desired: {
        products: 2,
        productsReview: 1,
        processes: 4,
        processesReview: 2,
        routes: 2,
        steps: 6,
      },
      plan: {
        productsToCreate: 2,
        processesToCreate: 4,
        routeVersionsToCreate: 2,
        routeStepsToCreate: 6,
      },
    });
    expect(r.errors).toEqual([]);
    const review = r.dataReview.map((i) => `${i.key}: ${i.detail}`).join("\n");
    expect(review).toMatch(/AC126X01R0: Paso repetido: routing_seq 900 42SH000 en los pasos 3, 4/);
    expect(review).toMatch(/AC126X01R0: 2 pasos con routing_seq 900/);
    expect(review).toMatch(/AC126X01R0: Discrepancia de fuente \(Sheet1 vs Sheet4\)/);
    expect(review).toMatch(/42CM000: Sin descripción/);
    expect(review).toMatch(/42RB115: Aparece 2 veces/);
    expect(await db.product.count()).toBe(0);
    expect(await db.catalogImport.count()).toBe(0);
  });

  it("apply imports faithfully, marks the database REAL, and a second run changes nothing", async () => {
    const src = await workbook(source(BASE));
    const first = await runCatalogImport(db, src, opts({ apply: true }));
    expect(first.applied).toBe(true);
    const product = await db.product.findUniqueOrThrow({
      where: { partNumber: "AC126X01R0" },
      include: {
        prices: true,
        routeVersions: {
          include: { steps: { orderBy: { sequence: "asc" }, include: { process: true } } },
        },
      },
    });
    expect(product).toMatchObject({
      description: null, // D8
      active: true, // REVIEW ≠ inactive
      dataReviewStatus: "REVIEW",
      prices: [], // D9: unknown price
    });
    expect(
      product.routeVersions[0].steps.map((s) => [
        s.sequence,
        s.routingSeq,
        s.process.code,
        s.requiresQualitySeal,
        s.stepClass,
      ]),
    ).toEqual([
      [1, 75, "42CM000", false, "REVIEW_REQUIRED"],
      [2, 325, "42RB115", false, "REVIEW_REQUIRED"],
      [3, 900, "42SH000", true, "REVIEW_REQUIRED"],
      [4, 900, "42SH000", true, "REVIEW_REQUIRED"],
    ]);
    expect(await db.process.findUniqueOrThrow({ where: { code: "42CM000" } })).toMatchObject({
      name: null,
      department: null,
      dataReviewStatus: "REVIEW",
      sourceMetadata: { is_core_107: "YES" }, // D10: metadata only
    });
    expect((await db.systemConfig.findUnique({ where: { key: "dataMode" } }))?.value).toBe("REAL");
    expect(await db.catalogImport.count()).toBe(1);

    const second = await runCatalogImport(db, src, opts({ apply: true }));
    expect(second.plan).toMatchObject({
      productsToCreate: 0,
      processesToCreate: 0,
      processesToFill: 0,
      routeVersionsToCreate: 0,
      routeStepsToCreate: 0,
      unchanged: { products: 2, processes: 4, routes: 2 },
    });
    expect(await db.product.count()).toBe(2);
    expect(await db.productRouteVersion.count()).toBe(2);
    expect(await db.productRouteStep.count()).toBe(6);
  });

  it("imported (unclassified) routes still create loads; classification and source changes are new versions", async () => {
    await runCatalogImport(db, await workbook(source(BASE)), opts({ apply: true }));
    const admin = await db.user.create({
      data: { username: "adm", displayName: "adm", passwordHash: "x", role: "ADMIN" },
    });
    const cc = await db.user.create({
      data: { username: "cc", displayName: "cc", passwordHash: "x", role: "CYCLE_COUNTER" },
    });
    const ccActor = { userId: cc.id, role: "CYCLE_COUNTER" as const, displayName: "cc" };
    const newLoad = () =>
      createLoadUseCase({ db }, ccActor, {
        clientActionId: id(),
        partNumber: "0387281",
        shopOrderNumber: "SO-1",
        quantity: 10,
      });
    // OLY-013 (user decision 2026-12-09): REVIEW_REQUIRED steps no longer block creating a load.
    await expect(newLoad()).resolves.toMatchObject({ code: expect.stringMatching(/^LOAD-/) });

    // Explicit, versioned classification (what OLYMPUS sends through the admin API): v2 OPERATIONAL.
    await publishProductRoute(
      { db },
      { userId: admin.id, role: "ADMIN", displayName: "adm" },
      {
        clientActionId: id(),
        partNumber: "0387281",
        steps: [
          { processCode: "42SF000", routingSeq: 300, stepClass: "OPERATIONAL" },
          { processCode: "42SH000", routingSeq: 900, stepClass: "OPERATIONAL" },
        ],
      },
    );
    const load = await newLoad();

    // Same source again: same operations/routing_seq → nothing (the classification is kept).
    const same = await runCatalogImport(db, await workbook(source(BASE)), opts({ apply: true }));
    expect(same.plan).toMatchObject({ routeVersionsToCreate: 0 });

    // The source route changes → v3 (REVIEW_REQUIRED again); the existing load keeps its route.
    const changed = BASE.map((r) =>
      r[0] === "0387281" && r[1] === 1 ? step("0387281", 1, 325, "42RB115") : r,
    );
    const r = await runCatalogImport(db, await workbook(source(changed)), opts({ apply: true }));
    expect(r.plan).toMatchObject({ routeVersionsToCreate: 1, productsToCreate: 0 });
    const versions = await db.productRouteVersion.findMany({
      where: { product: { partNumber: "0387281" } },
      orderBy: { version: "asc" },
    });
    expect(versions.map((v) => [v.version, v.isCurrent])).toEqual([
      [1, false],
      [2, false],
      [3, true],
    ]);
    const frozen = await db.loadRouteStep.findMany({
      where: { load: { code: load.code } },
      orderBy: { position: "asc" },
    });
    expect(
      frozen.map((s) => [
        s.processCodeSnapshot,
        s.routingSeqSnapshot,
        s.requiresQualitySeal,
        s.stepClassSnapshot,
      ]),
    ).toEqual([
      // BR-54: Quality on the last production step; SHIP is fulfilled at the dock.
      ["42SF000", 300, true, "OPERATIONAL"],
      ["42SH000", 900, false, "OPERATIONAL"],
    ]);
  });

  it("never writes into simulated data or with the wrong DATA_MODE (B6)", async () => {
    const src = await workbook(source(BASE));
    const env = await runCatalogImport(db, src, opts({ apply: true, dataMode: "MOCK" }));
    expect(env).toMatchObject({ applied: false, refusal: expect.stringMatching(/DATA_MODE=MOCK/) });
    await db.systemConfig.create({ data: { key: "dataMode", value: "MOCK" } });
    const mock = await runCatalogImport(db, src, opts({ apply: true }));
    expect(mock).toMatchObject({ applied: false, refusal: expect.stringMatching(/SIMULADOS/) });
    await db.systemConfig.delete({ where: { key: "dataMode" } });
    await db.process.create({ data: { code: "100", name: "Inyección" } });
    const unmarked = await runCatalogImport(db, src, opts({ apply: true }));
    expect(unmarked).toMatchObject({
      applied: false,
      refusal: expect.stringMatching(/no está marcada/),
    });
    expect(await db.product.count()).toBe(0);
  });

  it("file errors stop everything (nothing is guessed)", async () => {
    const broken = source([...BASE, ["AC126X01R0", 6, 950, "42XX999", null, null, null, "REVIEW"]]);
    const r = await runCatalogImport(db, await workbook(broken), opts({ apply: true }));
    expect(r.applied).toBe(false);
    expect(r.errors.map((e) => e.code)).toEqual(["UNKNOWN_PROCESS"]);
    expect(await db.product.count()).toBe(0);
  });
});
