import { describe, expect, it } from "vitest";
import { DomainError } from "../errors";
import { MAX_ROUTE_STEPS, createLoad } from "./create";
import { CC, QA, ROUTE_WITH_900, step, testCtx } from "../testing/fixtures";

const base = {
  sequence: 42,
  product: { id: "p", partNumber: "PN-1", active: true },
  shopOrderNumber: " SO-1 ",
  quantity: 150,
  route: { versionId: "rv-1", steps: ROUTE_WITH_900 },
};

describe("createLoad", () => {
  it("formats code, freezes route copy and starts at step 1", () => {
    const { state, events, frozenSteps } = createLoad(base, CC, testCtx());
    expect(state.code).toBe("LOAD-000042");
    expect(state.shopOrderNumber).toBe("SO-1");
    expect(frozenSteps.map((s) => s.processCode)).toEqual(["100", "200", "300", "900"]);
    // BR-55: Quality left the process; the template's 900 flag is not frozen.
    expect(frozenSteps.map((s) => s.requiresQualitySeal)).toEqual([false, false, false, false]);
    expect(frozenSteps[0].locationConfirmedAt).toBeInstanceOf(Date);
    expect(frozenSteps[1].locationConfirmedAt).toBeNull();
    expect(state.currentStepId).toBe(frozenSteps[0].id);
    expect(frozenSteps[0].status).toBe("IN_PROCESS");
    expect(events[0].type).toBe("LOAD_CREATED");
  });

  it("frozen route is a copy: mutating the template afterwards does not change the load", () => {
    const template = [step(1, "100", "Inyección"), step(2, "200", "Granallado")];
    const { frozenSteps } = createLoad(
      { ...base, route: { versionId: "rv", steps: template } },
      CC,
      testCtx(),
    );
    template[1].processName = "RENOMBRADO";
    template.push(step(3, "900", "Inspección", true));
    expect(frozenSteps.map((s) => s.processName)).toEqual(["Inyección", "Granallado"]);
  });

  it.each(["SYSTEM", "REVIEW_REQUIRED"] as const)(
    "a route with %s steps still creates the load, class frozen as is (OLY-013, former BR-48 lock)",
    (stepClass) => {
      const route = [
        step(1, "42CM000", ""),
        { ...step(2, "42OT999", "System Generated Inventory"), stepClass },
      ];
      const { state, frozenSteps } = createLoad(
        { ...base, route: { versionId: "rv", steps: route } },
        CC,
        testCtx(),
      );
      expect(state.code).toBe("LOAD-000042");
      expect(frozenSteps.map((s) => s.stepClass)).toEqual(["OPERATIONAL", stepClass]);
    },
  );

  it("an inactive process or a route over the route-publishing limit does not block the load (OLY-013)", () => {
    const inactive = [step(1, "100", "A"), { ...step(2, "200", "B"), processActive: false }];
    expect(
      createLoad({ ...base, route: { versionId: "rv", steps: inactive } }, CC, testCtx())
        .frozenSteps,
    ).toHaveLength(2);
    const long = Array.from({ length: MAX_ROUTE_STEPS + 1 }, (_, i) => step(i + 1, `P${i}`, ""));
    expect(
      createLoad({ ...base, route: { versionId: "rv", steps: long } }, CC, testCtx()).frozenSteps,
    ).toHaveLength(MAX_ROUTE_STEPS + 1);
  });

  it("an inactive product does not block the load (OLY-013, former BR-38 lock)", () => {
    const { state } = createLoad(
      { ...base, product: { ...base.product, active: false } },
      CC,
      testCtx(),
    );
    expect(state.code).toBe("LOAD-000042");
  });

  it("orders by sequence regardless of input order", () => {
    const route = [step(30, "300", "C"), step(10, "100", "A"), step(20, "200", "B")];
    const { frozenSteps } = createLoad(
      { ...base, route: { versionId: "rv", steps: route } },
      CC,
      testCtx(),
    );
    expect(frozenSteps.map((s) => [s.position, s.processCode])).toEqual([
      [1, "100"],
      [2, "200"],
      [3, "300"],
    ]);
  });

  it("shop order used by other PNs is allowed and recorded (BR-10)", () => {
    const { events, state } = createLoad(
      { ...base, shopOrderOtherPartNumbers: ["PN-9", "PN-1", "PN-9"] },
      CC,
      testCtx(),
    );
    expect(state.partNumber).toBe("PN-1");
    expect(events[1]).toEqual({
      type: "SHOP_ORDER_PN_DIFFERS",
      payload: { shopOrderNumber: "SO-1", partNumber: "PN-1", otherPartNumbers: ["PN-9"] },
    });
  });

  it("same PN under the same shop order emits nothing extra", () => {
    const { events } = createLoad({ ...base, shopOrderOtherPartNumbers: ["PN-1"] }, CC, testCtx());
    expect(events.map((e) => e.type)).toEqual(["LOAD_CREATED"]);
  });

  it("only Cycle Counter creates loads (BR-08)", () => {
    expect(() => createLoad(base, QA, testCtx())).toThrow(DomainError);
  });

  it.each([
    [{ quantity: 0 }, "INVALID_INPUT"],
    [{ quantity: 1.5 }, "INVALID_INPUT"],
    [{ shopOrderNumber: "  " }, "INVALID_INPUT"],
    [{ route: { versionId: "rv", steps: [] } }, "INVALID_STATE"],
  ])("rejects invalid input %o", (patch, code) => {
    try {
      createLoad({ ...base, ...patch }, CC, testCtx());
      throw new Error("should fail");
    } catch (e) {
      expect((e as DomainError).code).toBe(code);
    }
  });
});
